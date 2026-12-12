<?php

namespace Fleetbase\FleetOps\Orchestration\Engines;

use Fleetbase\FleetOps\Orchestration\Contracts\OrchestrationEngineInterface;
use Fleetbase\FleetOps\Orchestration\Support\OrchestrationPayloadBuilder;
use Fleetbase\FleetOps\Orchestration\Support\PlanContext;
use Fleetbase\FleetOps\Support\ServerText;
use Illuminate\Support\Collection;

/**
 * GreedyOrchestrationEngine.
 *
 * A simple, dependency-free allocation engine that assigns orders to vehicles
 * without requiring an external routing service such as VROOM.
 *
 * Algorithm:
 *   1. Sort orders by priority (descending) then scheduled_at (ascending).
 *   2. For each order, find the nearest available vehicle (by Haversine distance
 *      from the vehicle/driver location to the order pickup point).
 *   3. Assign the order to that vehicle and mark the vehicle as "occupied" for
 *      the purpose of this run (one order per vehicle per run by default; pass
 *      `allow_multi_order = true` in $options to allow multiple orders per vehicle).
 *
 * This engine is registered as 'greedy' in the OrchestrationEngineRegistry and is
 * used automatically when VROOM is unavailable or when the user explicitly
 * selects it in the orchestrator settings.
 */
class GreedyOrchestrationEngine implements OrchestrationEngineInterface
{
    public function getName(): string
    {
        return 'Greedy (built-in)';
    }

    public function getIdentifier(): string
    {
        return 'greedy';
    }

    /**
     * Run the greedy nearest-vehicle assignment.
     */
    public function allocate(Collection $orders, Collection $vehicles, array $options = []): array
    {
        if (($options['plan_context'] ?? null) instanceof PlanContext) {
            return $this->allocateForPlan($orders, $vehicles, $options['plan_context'], (bool) ($options['allow_multi_order'] ?? false));
        }

        $allowMulti = (bool) ($options['allow_multi_order'] ?? false);

        // Sort orders: highest priority first, then earliest scheduled_at
        $sorted = $orders->sortBy([
            fn ($a, $b) => ($b->orchestrator_priority ?? 0) <=> ($a->orchestrator_priority ?? 0),
            fn ($a, $b) => ($a->scheduled_at ?? now()) <=> ($b->scheduled_at ?? now()),
        ])->values();

        // Build a mutable list of available vehicles with their current location
        $vehiclePool = $vehicles->map(function ($vehicle) {
            $driver   = $vehicle->driver;
            $location = $driver?->location ?? $vehicle->location;

            return [
                'model'     => $vehicle,
                'id'        => $vehicle->public_id,
                'driver_id' => $driver?->public_id,
                'lat'       => $location?->getLat(),
                'lng'       => $location?->getLng(),
                'assigned'  => 0,
            ];
        })->values()->toArray();

        $assignments = [];
        $unassigned  = [];

        foreach ($sorted as $order) {
            $pickupLat = $order->payload?->pickup?->lat ?? null;
            $pickupLng = $order->payload?->pickup?->lng ?? null;

            // Find the best vehicle: nearest with capacity remaining
            $bestIdx  = null;
            $bestDist = PHP_INT_MAX;

            foreach ($vehiclePool as $idx => $v) {
                // In single-order mode, skip vehicles that already have an assignment
                if (!$allowMulti && $v['assigned'] > 0) {
                    continue;
                }

                if ($v['lat'] === null || $v['lng'] === null) {
                    // Vehicle has no known location — eligible but deprioritised
                    if ($bestIdx === null) {
                        $bestIdx = $idx;
                    }
                    continue;
                }

                if ($pickupLat !== null && $pickupLng !== null) {
                    $dist = $this->haversineDistance($v['lat'], $v['lng'], (float) $pickupLat, (float) $pickupLng);
                } else {
                    $dist = 0; // No pickup location — treat as zero distance
                }

                if ($dist < $bestDist) {
                    $bestDist = $dist;
                    $bestIdx  = $idx;
                }
            }

            if ($bestIdx === null) {
                $unassigned[] = $order->public_id;
                continue;
            }

            $v = $vehiclePool[$bestIdx];

            $assignments[] = [
                'order_id'   => $order->public_id,
                'vehicle_id' => $v['id'],
                'driver_id'  => $v['driver_id'],
                'sequence'   => ++$vehiclePool[$bestIdx]['assigned'],
                'arrival'    => null,
                'duration'   => null,
                'distance'   => $bestDist < PHP_INT_MAX ? (int) round($bestDist) : null,
            ];

            // Update vehicle's "current position" to the order dropoff so the
            // next order assigned to this vehicle is measured from the dropoff.
            if ($allowMulti) {
                $dropoffLat = $order->payload?->dropoff?->lat;
                $dropoffLng = $order->payload?->dropoff?->lng;
                if ($dropoffLat !== null && $dropoffLng !== null) {
                    $vehiclePool[$bestIdx]['lat'] = (float) $dropoffLat;
                    $vehiclePool[$bestIdx]['lng'] = (float) $dropoffLng;
                }
            }
        }

        return [
            'assignments' => $assignments,
            'unassigned'  => $unassigned,
            'summary'     => [
                'engine'     => 'greedy',
                'assigned'   => count($assignments),
                'unassigned' => count($unassigned),
            ],
        ];
    }

    /** Road distance ≈ straight line × this factor; driving speed for estimates (no road data here). */
    public const DETOUR_FACTOR   = 1.3;
    public const ESTIMATE_SPEED  = 40 / 3.6; // m/s

    /**
     * Greedy for one planning day (also the fallback when VROOM fails): vehicles start at the depot
     * rules of PlanContext, and an order goes to the nearest vehicle that has the skills, the capacity left
     * and the estimated driving time left for the trip and the way back. Every unassigned order gets a reason.
     * Distances and times are straight-line estimates.
     */
    protected function allocateForPlan(Collection $orders, Collection $vehicles, PlanContext $plan, bool $allowMulti): array
    {
        $built = OrchestrationPayloadBuilder::buildPlanVehicles($vehicles, $plan);
        $tasks = collect(OrchestrationPayloadBuilder::buildRouteTasks($orders))->keyBy('id');
        $pool  = array_map(fn (array $v) => $v + ['at' => $v['start'], 'used' => array_fill(0, count($v['capacity']), 0), 'driving' => 0, 'count' => 0], $built['vehicles']);

        $sorted = $orders->sortBy([
            fn ($a, $b) => ($b->orchestrator_priority ?? 0) <=> ($a->orchestrator_priority ?? 0),
            fn ($a, $b) => ($a->scheduled_at ?? now()) <=> ($b->scheduled_at ?? now()),
        ])->values();

        $assignments = [];
        $reasons     = [];
        foreach ($sorted as $order) {
            $task = $tasks->get($order->public_id);
            if (!$task || !empty($task['invalid'])) {
                $reasons[$order->public_id] = 'no_coordinates';
                continue;
            }
            $first = $task['stops'][0]['location'];
            $last  = $task['stops'][count($task['stops']) - 1]['location'];
            $trip  = $this->seconds($first, $last);

            $best     = null;
            $bestCost = PHP_INT_MAX;
            $why      = empty($pool) ? 'no_vehicle' : 'skills';
            foreach ($pool as $i => $v) {
                if (!$allowMulti && $v['count'] > 0) {
                    $why = $this->worse($why, 'no_vehicle_time');
                    continue;
                }
                if (!empty(array_diff($task['skills'] ?? [], $v['skills'] ?? []))) {
                    continue;
                }
                $fits = true;
                foreach ($task['amount'] ?? [] as $k => $need) {
                    if ($need > $v['capacity'][$k]) {
                        $fits = false;
                        $why  = $this->worse($why, 'capacity');
                        break;
                    }
                    if ($need + $v['used'][$k] > $v['capacity'][$k]) {
                        $fits = false;
                        $why  = $this->worse($why, 'no_vehicle_time');
                        break;
                    }
                }
                if (!$fits) {
                    continue;
                }
                $toFirst = $this->seconds($v['at'], $first);
                $back    = isset($v['end']) ? $this->seconds($last, $v['end']) : 0;
                if ($v['driving'] + $toFirst + $trip + $back > $v['max_travel_time']) {
                    $alone = $this->seconds($v['start'], $first) + $trip + $back;
                    $why   = $this->worse($why, $alone > $v['max_travel_time'] ? 'driving_limit' : 'no_vehicle_time');
                    continue;
                }
                if ($toFirst < $bestCost) {
                    $bestCost = $toFirst;
                    $best     = $i;
                }
            }

            if ($best === null) {
                $reasons[$order->public_id] = $why;
                continue;
            }

            $v                       = &$pool[$best];
            $v['driving']           += $bestCost + $trip;
            $v['at']                 = $last;
            foreach ($task['amount'] ?? [] as $k => $need) {
                $v['used'][$k] += $need;
            }
            $assignments[] = [
                'order_id'   => $order->public_id,
                'vehicle_id' => $v['id'],
                'driver_id'  => $v['driver_id'],
                'sequence'   => ++$v['count'],
                'arrival'    => null,
                'duration'   => null,
                'distance'   => (int) round($bestCost * static::ESTIMATE_SPEED),
                'plan_date'  => $plan->date(),
            ];
            unset($v);
        }

        $hours = round($plan->settings['max_driving_seconds_per_day'] / 3600, 1);

        return [
            'assignments' => $assignments,
            'unassigned'  => array_keys($reasons),
            'summary'     => [
                'engine'             => 'greedy',
                'assigned'           => count($assignments),
                'unassigned'         => count($reasons),
                'plan_date'          => $plan->date(),
                'timezone'           => $plan->timezone,
                'excluded_vehicles'  => $built['excluded'],
                'warnings'           => $built['warnings'],
                'unassigned_reasons' => array_map(fn ($id, $code) => ['order_id' => $id, 'reason' => $code, 'text' => ServerText::get('orchestrator.reason.' . $code, ['hours' => $hours])], array_keys($reasons), $reasons),
                'driving_estimate'   => 'straight_line',
            ],
        ];
    }

    /** Estimated driving seconds between two [lng, lat] points. */
    protected function seconds(array $from, array $to): int
    {
        return (int) round($this->haversineDistance($from[1], $from[0], $to[1], $to[0]) * static::DETOUR_FACTOR / static::ESTIMATE_SPEED);
    }

    /** Keep the most specific reason: a hard limit (skills, capacity, driving) over "no room left". */
    protected function worse(string $current, string $candidate): string
    {
        $rank = ['skills' => 0, 'capacity' => 1, 'driving_limit' => 2, 'no_vehicle_time' => 3, 'no_vehicle' => 4];

        return ($rank[$candidate] ?? 9) > ($rank[$current] ?? 9) ? $candidate : $current;
    }

    /**
     * Haversine distance in metres between two lat/lng points.
     */
    protected function haversineDistance(float $lat1, float $lng1, float $lat2, float $lng2): float
    {
        $R    = 6371000;
        $dLat = deg2rad($lat2 - $lat1);
        $dLng = deg2rad($lng2 - $lng1);
        $a    = sin($dLat / 2) ** 2 + cos(deg2rad($lat1)) * cos(deg2rad($lat2)) * sin($dLng / 2) ** 2;

        return $R * 2 * atan2(sqrt($a), sqrt(1 - $a));
    }
}
