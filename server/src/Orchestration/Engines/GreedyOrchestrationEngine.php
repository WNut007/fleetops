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
     * Greedy for one planning day (also the fallback when VROOM fails). Vehicles start at their plan start
     * (depot for a later day) at the start of their working hours. An order goes to the nearest vehicle that
     * has the skills and capacity, and whose estimated timeline still fits:
     *  - driving (with the way back) within the daily limit,
     *  - a rest whenever continuous driving reaches the limit (taken where the driver is, even mid-leg),
     *  - service at the stop and the order's delivery window,
     *  - back by the end of the working hours.
     * The same straight-line estimate gives the arrivals and route totals, so the figures shown match the checks.
     * An unassigned order gets the reason a fresh vehicle would fail on (same order of checks as VROOM).
     */
    protected function allocateForPlan(Collection $orders, Collection $vehicles, PlanContext $plan, bool $allowMulti): array
    {
        $built = OrchestrationPayloadBuilder::buildPlanVehicles($vehicles, $plan);
        $tasks = collect(OrchestrationPayloadBuilder::buildRouteTasks($orders))->keyBy('id');
        $pool  = array_map(fn (array $v) => $this->freshState($v), $built['vehicles']);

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

            $best = null;
            $next = null;
            foreach ($pool as $i => $state) {
                if ((!$allowMulti && $state['count'] > 0) || !$this->eligible($task, $state)) {
                    continue;
                }
                $try = $this->extend($state, $task, $plan);
                if (is_array($try) && ($best === null || $try['approach'] < $next['approach'])) {
                    $best = $i;
                    $next = $try;
                }
            }

            if ($best === null) {
                $reasons[$order->public_id] = $this->diagnosePlan($task, $built['vehicles'], $plan);
                continue;
            }

            $pool[$best]                  = $next;
            $assignments[]                = [
                'order_id'   => $order->public_id,
                'vehicle_id' => $next['id'],
                'driver_id'  => $next['driver_id'],
                'sequence'   => $next['count'],
                'arrival'    => $next['arrival'],
                'duration'   => $next['driving'],
                'distance'   => $next['distance'],
                'plan_date'  => $plan->date(),
            ];
        }

        // route totals include the way back; the same figures feed summary.distance / duration
        $totals  = [];
        $driving = [];
        foreach ($pool as $state) {
            if ($state['count'] === 0) {
                continue;
            }
            $closed                  = $this->close($state, $plan);
            $totals[$state['id']]    = ['route_distance' => $closed['distance'], 'route_duration' => $closed['driving']];
            $driving[$state['id']]   = [
                'driving_seconds'         => $closed['driving'],
                'longest_stretch_seconds' => $closed['longest'],
                'rests'                   => $closed['rests'],
            ];
        }
        foreach ($assignments as &$assignment) {
            $assignment += $totals[$assignment['vehicle_id']];
        }
        unset($assignment);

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
                'distance'           => (int) array_sum(array_column($totals, 'route_distance')),
                'duration'           => (int) array_sum(array_column($totals, 'route_duration')),
                'metrics'            => 'estimated',
                'driving'            => $driving,
                'driving_rules'      => [
                    'max_driving_seconds_per_day'    => (int) $plan->settings['max_driving_seconds_per_day'],
                    'max_continuous_driving_seconds' => $plan->maxContinuousDriving(),
                    'driving_break_seconds'          => $plan->breakSeconds(),
                ],
                'excluded_vehicles'  => $built['excluded'],
                'warnings'           => $built['warnings'],
                'unassigned_reasons' => array_map(fn ($id, $code) => ['order_id' => $id, 'reason' => $code, 'text' => ServerText::get('orchestrator.reason.' . $code, ['hours' => $hours])], array_keys($reasons), $reasons),
                'driving_estimate'   => 'straight_line',
            ],
        ];
    }

    /** An empty vehicle at its plan start, at the start of its working hours. */
    protected function freshState(array $v): array
    {
        return $v + [
            'at'       => $v['start'],
            'clock'    => (int) $v['time_window'][0],
            'used'     => array_fill(0, count($v['capacity']), 0),
            'driving'  => 0,
            'distance' => 0,
            'cont'     => 0,
            'longest'  => 0,
            'rests'    => 0,
            'count'    => 0,
            'arrival'  => null,
            'approach' => 0,
        ];
    }

    protected function eligible(array $task, array $state): bool
    {
        if (!empty(array_diff($task['skills'] ?? [], $state['skills'] ?? []))) {
            return false;
        }
        foreach ($task['amount'] ?? [] as $k => $need) {
            if ($need + $state['used'][$k] > $state['capacity'][$k]) {
                return false;
            }
        }

        return true;
    }

    /**
     * The state after driving to the task's stops (service and delivery window at the last stop).
     * Returns the reason code instead when the task does not fit (checked with the way back).
     */
    protected function extend(array $state, array $task, PlanContext $plan): array|string
    {
        $stops = array_column($task['stops'], 'location');
        $s     = $state;
        foreach ($stops as $n => $location) {
            $leg = $this->seconds($s['at'], $location);
            if ($n === 0) {
                $s['approach'] = $leg;
            }
            $s = $this->drive($s, $location, $leg, $plan);
        }
        $window = $task['time_windows'][0] ?? null;
        if ($window) {
            if ($s['clock'] > $window[1]) {
                return 'time_window';
            }
            $s['clock'] = max($s['clock'], (int) $window[0]);
        }
        $s['arrival'] = $s['clock'];
        $s['clock'] += (int) ($task['service'] ?? 0);
        foreach ($task['amount'] ?? [] as $k => $need) {
            $s['used'][$k] += $need;
        }
        $s['count']++;

        $closed = $this->close($s, $plan);
        if ($closed['driving'] > $s['max_travel_time']) {
            return 'driving_limit';
        }
        if ($closed['clock'] > $s['time_window'][1]) {
            return 'no_vehicle_time';
        }

        return $s;
    }

    /** The state after the way back to the route end (or as is when the route ends at the last stop). */
    protected function close(array $state, PlanContext $plan): array
    {
        return isset($state['end']) ? $this->drive($state, $state['end'], $this->seconds($state['at'], $state['end']), $plan) : $state;
    }

    /** Drives one leg, resting whenever continuous driving reaches the limit. */
    protected function drive(array $s, array $to, int $seconds, PlanContext $plan): array
    {
        $limit       = $plan->maxContinuousDriving();
        $s['distance'] += (int) round($seconds * static::ESTIMATE_SPEED);
        $s['driving']  += $seconds;
        $left           = $seconds;
        while ($limit > 0 && $s['cont'] + $left > $limit) {
            $part         = $limit - $s['cont'];
            $s['clock']  += $part + $plan->breakSeconds();
            $left        -= $part;
            $s['longest'] = max($s['longest'], $limit);
            $s['cont']    = 0;
            $s['rests']++;
        }
        $s['clock']  += $left;
        $s['cont']   += $left;
        $s['longest'] = max($s['longest'], $s['cont']);
        $s['at']      = $to;

        return $s;
    }

    /** Why no vehicle took the order: the first rule even an empty vehicle cannot meet. */
    protected function diagnosePlan(array $task, array $fleet, PlanContext $plan): string
    {
        if (!$fleet) {
            return 'no_vehicle';
        }
        $skilled = array_filter($fleet, fn ($v) => empty(array_diff($task['skills'] ?? [], $v['skills'] ?? [])));
        if (!$skilled) {
            return 'skills';
        }
        $fitting = array_filter($skilled, fn ($v) => $this->eligible($task, $this->freshState($v)));
        if (!$fitting) {
            return 'capacity';
        }
        $codes = [];
        foreach ($fitting as $v) {
            $try = $this->extend($this->freshState($v), $task, $plan);
            if (is_array($try)) {
                return 'no_vehicle_time'; // an empty vehicle could, the ones left are full or out of time
            }
            $codes[] = $try;
        }
        if (count(array_unique($codes)) === 1 && $codes[0] === 'driving_limit') {
            return 'driving_limit'; // too far for the daily limit on every vehicle that could carry it
        }

        return in_array('time_window', $codes, true) ? 'time_window' : 'no_vehicle_time';
    }

    /** Estimated driving seconds between two [lng, lat] points. */
    protected function seconds(array $from, array $to): int
    {
        return (int) round($this->haversineDistance($from[1], $from[0], $to[1], $to[0]) * static::DETOUR_FACTOR / static::ESTIMATE_SPEED);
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
