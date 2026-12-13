<?php

namespace Fleetbase\FleetOps\Orchestration\Engines;

use Fleetbase\FleetOps\Orchestration\Contracts\OrchestrationEngineInterface;
use Fleetbase\FleetOps\Orchestration\Support\OrchestrationPayloadBuilder;
use Fleetbase\FleetOps\Orchestration\Support\PlanContext;
use Fleetbase\FleetOps\Orchestration\Support\VehicleRoutingProfile;
use Fleetbase\FleetOps\Support\Routing\HostPolicy;
use Fleetbase\FleetOps\Support\Routing\ValhallaClient;
use Fleetbase\FleetOps\Support\ServerText;
use Fleetbase\Models\Setting;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * VroomOrchestrationEngine.
 *
 * Self-contained VROOM integration for the FleetOps Orchestrator Workbench.
 * This engine does NOT depend on the optional `fleetbase/vroom` extension —
 * it communicates directly with the VROOM HTTP API using the same base URI
 * and API-key convention that the extension uses, so the two are compatible
 * when both are installed.
 *
 * Resolution order for configuration:
 *
 *   1. Company-level setting  — organization override
 *   2. System-level setting   — admin default
 *   3. Environment/config fallback
 *   4. No key                 — requests are sent without an api_key parameter
 *      (works for self-hosted VROOM instances that do not require auth)
 *
 *   Base URI and endpoint mode follow the same precedence, with endpoint mode
 *   controlling whether requests are posted to `/solve` or directly to the
 *   configured binary host.
 *
 *   Timeout:  `VROOM_TIMEOUT` env (default 30 s)
 *
 * The VROOM HTTP API endpoint used is `POST {base_uri}/solve`, matching the
 * verso-optim.com hosted service and the fleetbase/vroom extension.
 */
class VroomOrchestrationEngine implements OrchestrationEngineInterface
{
    /**
     * Arrivals below this (2001-09-09) are offsets from the route start, not unix timestamps.
     */
    protected const ABSOLUTE_TIMESTAMP_THRESHOLD = 1000000000;

    /**
     * The company whose VROOM settings apply to the current allocation run.
     * Resolved from the orders so queued runs work without a company session.
     */
    protected ?string $companyUuid = null;

    public function getName(): string
    {
        return 'VROOM';
    }

    public function getIdentifier(): string
    {
        return 'vroom';
    }

    /**
     * Run the VROOM VRP solver.
     *
     * Constructs a VROOM-format payload from the normalized route tasks/vehicles
     * produced by OrchestrationPayloadBuilder, calls the VROOM HTTP API, and
     * maps the response back to the standard OrchestrationEngineInterface result
     * shape.
     *
     * @throws \RuntimeException if the VROOM API is unreachable or returns an error
     */
    public function allocate(Collection $orders, Collection $vehicles, array $options = []): array
    {
        $this->companyUuid = data_get($orders->first(), 'company_uuid');

        if (($options['allocation_strategy'] ?? null) === 'capacity_only') {
            return $this->allocateCapacityOnly($orders, $vehicles, $options);
        }

        $plan  = ($options['plan_context'] ?? null) instanceof PlanContext
            ? $options['plan_context']
            : PlanContext::forCompany($this->companyUuid, $options['plan_date'] ?? null, $orders);
        $tasks = OrchestrationPayloadBuilder::buildRouteTasks($orders);
        $built = OrchestrationPayloadBuilder::buildPlanVehicles($vehicles, $plan);

        [$routeTasks, $invalidTasks] = $this->partitionRouteTasks($tasks);
        $invalidTasks                = array_map(fn (array $t) => $t + ['reason_code' => 'no_coordinates'], $invalidTasks);

        // A run may force one profile for every vehicle (comparisons); normally each vehicle has its own.
        $forced = in_array($options['profile'] ?? null, [VehicleRoutingProfile::AUTO, VehicleRoutingProfile::TRUCK], true) ? $options['profile'] : null;
        $fleet  = array_map(fn (array $v) => $forced ? array_merge($v, ['profile' => $forced]) : $v, $built['vehicles']);

        $context = [
            'plan_date'         => $plan->date(),
            'timezone'          => $plan->timezone,
            'excluded_vehicles' => $built['excluded'],
            'warnings'          => $built['warnings'],
        ];

        if (empty($routeTasks) || empty($fleet)) {
            $reason = empty($fleet) ? 'no_vehicle' : null;

            return $this->finishPlanResult([
                'assignments' => [],
                'unassigned'  => $reason ? array_column($routeTasks, 'id') : [],
                'summary'     => ['engine' => 'vroom'],
            ], $invalidTasks, $routeTasks, $fleet, null, $plan, $context, $reason);
        }

        // ── Distance tables: one per profile, fetched once (VROOM then needs no router for them) ──
        $index    = [];
        $locate   = function (array $point) use (&$index): int {
            $key = round($point[0], 6) . ',' . round($point[1], 6);

            return $index[$key] ??= count($index);
        };
        foreach ($fleet as $v) {
            $locate($v['start']);
            if (isset($v['end'])) {
                $locate($v['end']);
            }
        }
        foreach ($routeTasks as $t) {
            $locate($t['stops'][0]['location']);
            $locate($t['stops'][count($t['stops']) - 1]['location']);
        }
        $locations = array_map(fn (string $k) => array_map('floatval', explode(',', $k)), array_flip($index));
        ksort($locations);

        $matrices = null;
        try {
            $matrices                  = ValhallaClient::matrices(array_values($locations), array_column($fleet, 'profile'), $this->companyUuid);
            $context['distance_table'] = 'valhalla';
            $context['distance_table_cache'] = ValhallaClient::$lastCache;
        } catch (\Throwable $e) {
            // Without tables VROOM asks its own router; points it cannot route then fail the whole solve.
            Log::warning('[VroomOrchestrationEngine] distance table unavailable: ' . $e->getMessage());
            $context['distance_table'] = 'vroom_router';
            $context['warnings'][]     = ['code' => 'distance_table_unavailable', 'message' => $e->getMessage()];
        }

        if ($matrices) {
            // Orders with a stop off the road network are refused on their own instead of failing every order.
            $unroutable = $this->unroutableIndexes($matrices);
            $keep       = [];
            foreach ($routeTasks as $t) {
                $first = $locate($t['stops'][0]['location']);
                $last  = $locate($t['stops'][count($t['stops']) - 1]['location']);
                if (isset($unroutable[$first]) || isset($unroutable[$last])) {
                    $invalidTasks[] = $t + ['reason_code' => 'unroutable', 'reason' => ServerText::get('orchestrator.reason.unroutable')];
                    continue;
                }
                $keep[] = $t;
            }
            $routeTasks = $keep;
            $fleet      = array_values(array_filter($fleet, function (array $v) use ($locate, $unroutable, &$context) {
                $bad = isset($unroutable[$locate($v['start'])]) || (isset($v['end']) && isset($unroutable[$locate($v['end'])]));
                if ($bad) {
                    $context['excluded_vehicles'][] = ['vehicle_id' => $v['id'], 'driver_id' => $v['driver_id'], 'reason' => 'unroutable_start'];
                }

                return !$bad;
            }));
            $matrices = $this->fillUnroutable($matrices);
        }

        if (empty($routeTasks) || empty($fleet)) {
            return $this->finishPlanResult([
                'assignments' => [],
                'unassigned'  => empty($fleet) ? array_column($routeTasks, 'id') : [],
                'summary'     => ['engine' => 'vroom'],
            ], $invalidTasks, $routeTasks, $fleet, $matrices, $plan, $context, empty($fleet) ? 'no_vehicle' : null);
        }

        $jobIdReverse = [];
        $payload      = $this->planPayload($routeTasks, $fleet, $matrices ? $locate : null, $matrices, $plan, $jobIdReverse, $options);
        $result       = $this->callVroom($payload);
        $result       = $this->enforceContinuousDriving($result, $payload, $plan, $context);
        $context['rest_dropped'] = array_values(array_unique(array_map(fn ($id) => $jobIdReverse[$id] ?? $id, $context['_rest_dropped_ids'] ?? [])));
        unset($context['_rest_dropped_ids']);

        return $this->finishPlanResult(
            $this->mapVroomResponse($result, $jobIdReverse),
            $invalidTasks,
            $routeTasks,
            $fleet,
            $matrices ? ['tables' => $matrices, 'locate' => $locate] : null,
            $plan,
            $context
        );
    }

    /**
     * VROOM request for one planning day. Each vehicle has its own profile, working hours and daily
     * driving limit; tasks carry both a matrix index and coordinates (for geometry). Rests are added
     * afterwards, only to routes that need them (enforceContinuousDriving): a rest fixed in advance
     * makes VROOM move the start of short routes to fit it.
     */
    protected function planPayload(array $routeTasks, array $fleet, ?callable $locate, ?array $matrices, PlanContext $plan, array &$jobIdReverse, array $options = []): array
    {
        $payload = [
            'jobs'      => [],
            'shipments' => [],
            'vehicles'  => array_map(function (array $v) use ($locate, $plan) {
                $vehicle = [
                    'id'              => crc32($v['id']), // VROOM requires integer IDs
                    'description'     => json_encode(['vehicle_id' => $v['id'], 'driver_id' => $v['driver_id'], 'profile' => $v['profile']]),
                    'profile'         => $v['profile'],
                    'start'           => $v['start'],
                    'capacity'        => $v['capacity'],
                    'time_window'     => $v['time_window'],
                    'max_travel_time' => $v['max_travel_time'],
                ];
                if ($locate) {
                    $vehicle['start_index'] = $locate($v['start']);
                }
                if (isset($v['end'])) {
                    $vehicle['end'] = $v['end'];
                    if ($locate) {
                        $vehicle['end_index'] = $locate($v['end']);
                    }
                }
                foreach (['skills', 'max_tasks'] as $key) {
                    if (isset($v[$key])) {
                        $vehicle[$key] = $v[$key];
                    }
                }
                return $vehicle;
            }, $fleet),
            'options' => ['g' => true],
        ];

        foreach ($routeTasks as $task) {
            $item = count($task['stops']) > 1 ? $this->mapTaskToShipment($task, $jobIdReverse) : $this->mapTaskToVroomJob($task, $jobIdReverse);
            if (!$item) {
                continue;
            }
            if ($locate) {
                foreach (['pickup', 'delivery'] as $end) {
                    if (isset($item[$end])) {
                        $item[$end]['location_index'] = $locate($item[$end]['location']);
                    }
                }
                if (isset($item['location'])) {
                    $item['location_index'] = $locate($item['location']);
                }
            }
            $payload[count($task['stops']) > 1 ? 'shipments' : 'jobs'][] = $item;
        }

        if ($matrices) {
            $payload['matrices'] = $matrices;
        }
        foreach (['jobs', 'shipments'] as $key) {
            if (empty($payload[$key])) {
                unset($payload[$key]);
            }
        }

        return $payload;
    }

    /**
     * Matrix indexes Valhalla cannot route: a point whose row or column is empty for most other points
     * (in any profile). One empty cell between two good points is not enough: that pair just gets a huge cost.
     *
     * @return array<int, true>
     */
    protected function unroutableIndexes(array $matrices): array
    {
        $bad = [];
        foreach ($matrices as $table) {
            $durations = $table['durations'];
            $n         = count($durations);
            if ($n < 2) {
                continue;
            }
            for ($i = 0; $i < $n; $i++) {
                $rowNull = 0;
                $colNull = 0;
                for ($j = 0; $j < $n; $j++) {
                    if ($i === $j) {
                        continue;
                    }
                    $rowNull += $durations[$i][$j] === null ? 1 : 0;
                    $colNull += $durations[$j][$i] === null ? 1 : 0;
                }
                if ($rowNull * 2 > $n - 1 || $colNull * 2 > $n - 1) {
                    $bad[$i] = true;
                }
            }
        }

        return $bad;
    }

    /** Remaining empty cells get a cost no plan can afford, so VROOM never uses them. */
    protected function fillUnroutable(array $matrices): array
    {
        foreach ($matrices as $profile => $table) {
            foreach (['durations' => 30 * 86400, 'distances' => 50000000] as $key => $huge) {
                foreach ($table[$key] as $i => $row) {
                    foreach ($row as $j => $cell) {
                        if ($cell === null) {
                            $matrices[$profile][$key][$i][$j] = $i === $j ? 0 : $huge;
                        }
                    }
                }
            }
        }

        return $matrices;
    }

    /**
     * The 4 h / 30 min rule: a route with a driving stretch over the limit is solved again for that
     * vehicle alone, with rests due every (limit - rest) from its actual start. The new route is kept
     * only if it still carries every task; a stretch still over the limit is reported in `driving_violations`.
     */
    protected function enforceContinuousDriving(array $result, array $payload, PlanContext $plan, array &$context): array
    {
        $limit = $plan->maxContinuousDriving();
        foreach ($result['routes'] ?? [] as $r => $route) {
            if (PlanContext::drivingStretches($route)['longest'] > $limit) {
                $vehicle = collect($payload['vehicles'])->firstWhere('id', $route['vehicle']);
                $retry   = $vehicle ? $this->resolveWithRests($route, $vehicle, $payload, $plan) : null;
                if ($retry) {
                    $route = $retry['route'];
                    // orders the rested route cannot fit in the working day: refused with a reason, never driven unrested
                    foreach ($retry['dropped'] as $task) {
                        $result['unassigned'][]         = $task;
                        $context['_rest_dropped_ids'][] = $task['id'];
                    }
                }
            }
            $result['routes'][$r] = $route;

            $driving = PlanContext::drivingStretches($route);
            $desc    = json_decode($route['description'] ?? '{}', true);
            $context['driving'][$desc['vehicle_id'] ?? $route['vehicle']] = [
                'driving_seconds'         => $driving['total'],
                'longest_stretch_seconds' => $driving['longest'],
                'rests'                   => count($driving['rests']),
            ];
            if ($driving['longest'] > $limit) {
                $context['driving_violations'][] = ['vehicle_id' => $desc['vehicle_id'] ?? null, 'longest_stretch_seconds' => $driving['longest'], 'limit_seconds' => $limit];
            }
        }

        if (!empty($context['_rest_dropped_ids'])) {
            $result = $this->placeDroppedOnIdleVehicles($result, $payload, $plan, $context);
        }

        return $this->totalsFromRoutes($result);
    }

    /** Summary totals of the routes as they finally stand (after rest re-solves and the second pass). */
    protected function totalsFromRoutes(array $result): array
    {
        $routes  = $result['routes'] ?? [];
        $summary = $result['summary'] ?? [];
        foreach (['distance', 'duration', 'service', 'waiting_time'] as $key) {
            if (array_key_exists($key, $summary) || $routes) {
                $summary[$key] = (int) array_sum(array_map(fn ($r) => (int) ($r[$key] ?? 0), $routes));
            }
        }
        $summary['routes'] = count($routes);
        $result['summary'] = $summary;

        return $result;
    }

    /**
     * Orders a rested route could not keep are offered to the vehicles the plan left idle, each with one
     * rest (a second when its day is long enough). Kept only when every stretch meets the continuous limit.
     */
    protected function placeDroppedOnIdleVehicles(array $result, array $payload, PlanContext $plan, array &$context): array
    {
        $limit = $plan->maxContinuousDriving();
        $used  = array_column($result['routes'] ?? [], 'vehicle');
        $idle  = array_values(array_filter($payload['vehicles'], fn ($v) => !in_array($v['id'], $used, true)));
        $ids   = array_values(array_unique($context['_rest_dropped_ids']));
        if (!$idle) {
            return $result;
        }

        $request = ['options' => $payload['options']];
        if (isset($payload['matrices'])) {
            $request['matrices'] = $payload['matrices'];
        }
        $jobs      = array_values(array_filter($payload['jobs'] ?? [], fn ($j) => in_array($j['id'], $ids, true)));
        $shipments = array_values(array_filter($payload['shipments'] ?? [], fn ($s) => in_array($s['delivery']['id'], $ids, true) || in_array($s['pickup']['id'], $ids, true)));
        if ($jobs) {
            $request['jobs'] = $jobs;
        }
        if ($shipments) {
            $request['shipments'] = $shipments;
        }

        $requests = array_map(fn (bool $relaxed) => $request + ['vehicles' => array_map(
            fn ($v) => array_merge($v, ['breaks' => $this->restChain($plan, (int) $v['time_window'][0], $v['time_window'], 1, $relaxed)]),
            $idle
        )], [false, true]);
        foreach ($this->callVroomMany($requests, 'idle_vehicle') as $solved) {
            if (!is_array($solved)) {
                continue;
            }
            $routes = array_filter($solved['routes'] ?? [], fn ($r) => PlanContext::drivingStretches($r)['longest'] <= $limit);
            if (count($routes) !== count($solved['routes'] ?? [])) {
                continue; // a route still drives too long without a rest
            }
            $placed = [];
            foreach ($routes as $route) {
                $result['routes'][] = $route;
                $driving            = PlanContext::drivingStretches($route);
                $desc               = json_decode($route['description'] ?? '{}', true);
                $context['driving'][$desc['vehicle_id'] ?? $route['vehicle']] = [
                    'driving_seconds'         => $driving['total'],
                    'longest_stretch_seconds' => $driving['longest'],
                    'rests'                   => count($driving['rests']),
                ];
                foreach ($route['steps'] as $step) {
                    if (in_array($step['type'] ?? null, ['job', 'pickup', 'delivery'], true)) {
                        $placed[] = $step['id'];
                    }
                }
            }
            $result['unassigned']          = array_values(array_filter($result['unassigned'] ?? [], fn ($u) => !in_array($u['id'], $placed, true)));
            $context['_rest_dropped_ids']  = array_values(array_diff($ids, $placed));
            $context['rest_second_pass']   = ['placed' => count(array_intersect($ids, $placed)), 'vehicles' => count($routes)];

            return $result;
        }

        return $result;
    }

    /**
     * Re-solves one vehicle's route with rests so no stretch of driving exceeds the continuous limit.
     * The number of rests comes from the route's own driving time (one more is tried too), each with a
     * strict window (rest due before the limit even with no service time) and a relaxed one (checked
     * afterwards). A result is used only when its measured stretches meet the limit. If none keeps every
     * order, the compliant result with the fewest left out is used and those orders are returned as
     * dropped, so they are refused with a reason instead of being driven without a rest.
     *
     * @return array{route: array, dropped: array}|null null: nothing compliant was found (the violation is reported)
     */
    protected function resolveWithRests(array $route, array $vehicle, array $payload, PlanContext $plan): ?array
    {
        $limit = $plan->maxContinuousDriving();
        $start = (int) ($route['steps'][0]['arrival'] ?? $vehicle['time_window'][0]);
        $total = PlanContext::drivingStretches($route)['total'];
        $need  = max(1, (int) ceil($total / max(1, $limit)) - 1);

        $ids     = collect($route['steps'])->whereIn('type', ['job', 'pickup', 'delivery'])->pluck('id')->all();
        $request = ['options' => $payload['options']];
        if (isset($payload['matrices'])) {
            $request['matrices'] = $payload['matrices'];
        }
        $jobs      = array_values(array_filter($payload['jobs'] ?? [], fn ($j) => in_array($j['id'], $ids, true)));
        $shipments = array_values(array_filter($payload['shipments'] ?? [], fn ($s) => in_array($s['delivery']['id'], $ids, true)));
        if ($jobs) {
            $request['jobs'] = $jobs;
        }
        if ($shipments) {
            $request['shipments'] = $shipments;
        }

        $candidates = [];
        foreach ([[$need, false], [$need, true], [$need + 1, false], [$need + 1, true]] as [$count, $relaxed]) {
            $rests = $this->restChain($plan, $start, $vehicle['time_window'], $count, $relaxed);
            if (count($rests) >= $count) {
                $candidates[] = $request + ['vehicles' => [array_merge($vehicle, ['breaks' => $rests])]];
            }
        }

        $best = null;
        foreach ($this->callVroomMany($candidates, 'rest') as $solved) {
            if (!is_array($solved)) {
                continue; // that candidate failed
            }
            $new = $solved['routes'][0] ?? null;
            if (!$new || PlanContext::drivingStretches($new)['longest'] > $limit) {
                continue;
            }
            $dropped = $solved['unassigned'] ?? [];
            if (!$dropped) {
                return ['route' => $new, 'dropped' => []];
            }
            if (!$best || count($dropped) < count($best['dropped'])) {
                $best = ['route' => $new, 'dropped' => $dropped];
            }
        }

        return $best;
    }

    /** $count rests from $from: strict windows from PlanContext::breakAfter, relaxed ones from 1 h to the limit after the last. */
    protected function restChain(PlanContext $plan, int $from, array $window, int $count, bool $relaxed): array
    {
        $rests = [];
        while (count($rests) < $count) {
            $id = count($rests) + 1;
            if ($relaxed) {
                $latest = min($from + $plan->maxContinuousDriving(), $window[1] - $plan->breakSeconds());
                $rest   = $latest > $from + 3600
                    ? ['id' => $id, 'service' => $plan->breakSeconds(), 'time_windows' => [[$from + 3600, $latest]], 'description' => 'driving_rest']
                    : null;
            } else {
                $rest = $plan->breakAfter($id, $from, $window);
            }
            if (!$rest) {
                break;
            }
            $rests[] = $rest;
            $from    = $rest['time_windows'][0][1] + $rest['service'];
        }

        return $rests;
    }

    /**
     * Adds plan date, invalid orders, a reason for every unassigned order, excluded vehicles, warnings
     * and driving figures to the result.
     */
    protected function finishPlanResult(array $result, array $invalidTasks, array $routeTasks, array $fleet, ?array $tables, PlanContext $plan, array $context, ?string $forcedReason = null): array
    {
        $result = $this->mergeInvalidTasks($result, $invalidTasks);

        $byId    = collect($routeTasks)->keyBy('id');
        $invalid = collect($invalidTasks)->keyBy('id');
        $reasons = [];
        foreach ($result['unassigned'] ?? [] as $orderId) {
            $code = match (true) {
                $invalid->has($orderId)                                  => $invalid[$orderId]['reason_code'] ?? 'no_coordinates',
                in_array($orderId, $context['rest_dropped'] ?? [], true) => 'driving_rest',
                default                                                  => $forcedReason ?? $this->diagnose($byId->get($orderId), $fleet, $tables),
            };
            $hours     = round($plan->settings['max_driving_seconds_per_day'] / 3600, 1);
            $reasons[] = ['order_id' => $orderId, 'reason' => $code, 'text' => ServerText::get('orchestrator.reason.' . $code, ['hours' => $hours])];
        }

        $result['assignments'] = array_map(fn (array $a) => $a + ['plan_date' => $plan->date()], $result['assignments'] ?? []);
        $result['summary']     = array_merge($result['summary'] ?? [], $context, [
            'unassigned_reasons' => $reasons,
            'driving_rules'      => [
                'max_driving_seconds_per_day'    => (int) $plan->settings['max_driving_seconds_per_day'],
                'max_continuous_driving_seconds' => $plan->maxContinuousDriving(),
                'driving_break_seconds'          => $plan->breakSeconds(),
            ],
            'profiles'           => array_count_values(array_column($fleet, 'profile')),
        ]);

        return $result;
    }

    /**
     * Why an order was left out: the first rule no vehicle can meet, else "no capacity or time left".
     */
    protected function diagnose(?array $task, array $fleet, ?array $tables): string
    {
        if (!$task) {
            return 'no_vehicle_time';
        }
        $skills = $task['skills'] ?? [];
        $fit    = array_filter($fleet, fn (array $v) => empty(array_diff($skills, $v['skills'] ?? [])));
        if (empty($fit)) {
            return 'skills';
        }
        $amount = $task['amount'] ?? [];
        $fit    = array_filter($fit, function (array $v) use ($amount) {
            foreach ($amount as $i => $need) {
                if ($need > ($v['capacity'][$i] ?? 0)) {
                    return false;
                }
            }

            return true;
        });
        if (empty($fit)) {
            return 'capacity';
        }
        $window = $task['time_windows'][0] ?? null;
        if ($window) {
            $fit = array_filter($fit, fn (array $v) => $window[0] < $v['time_window'][1] && $window[1] > $v['time_window'][0]);
            if (empty($fit)) {
                return 'time_window';
            }
        }
        if ($tables) {
            $first = $tables['locate']($task['stops'][0]['location']);
            $last  = $tables['locate']($task['stops'][count($task['stops']) - 1]['location']);
            $fit   = array_filter($fit, function (array $v) use ($tables, $first, $last) {
                $d     = $tables['tables'][$v['profile']]['durations'] ?? null;
                $start = $tables['locate']($v['start']);
                $end   = isset($v['end']) ? $tables['locate']($v['end']) : null;
                if (!$d) {
                    return true;
                }
                $driving = $d[$start][$first] + $d[$first][$last] + ($end !== null ? $d[$last][$end] : 0);

                return $driving <= $v['max_travel_time'];
            });
            if (empty($fit)) {
                return 'driving_limit';
            }
        }

        return 'no_vehicle_time';
    }

    protected function allocateCapacityOnly(Collection $orders, Collection $vehicles, array $options = []): array
    {
        $tasks         = OrchestrationPayloadBuilder::buildCapacityTasks($orders);
        $vroomVehicles = OrchestrationPayloadBuilder::buildCapacityVehicles($vehicles);

        [$capacityTasks, $invalidTasks] = $this->partitionRouteTasks($tasks);

        if (empty($capacityTasks)) {
            return $this->mergeInvalidTasks([
                'assignments' => [],
                'unassigned'  => [],
                'summary'     => [
                    'engine'              => 'vroom',
                    'allocation_strategy' => 'capacity_only',
                ],
            ], $invalidTasks);
        }

        $jobIdReverse = [];
        $vroomPayload = $this->buildCapacityOnlyPayload($capacityTasks, $vroomVehicles, $options, $jobIdReverse);

        if (empty($vroomPayload['vehicles'])) {
            $vehiclePacking   = $this->resolveVehiclePacking($options);
            $vehicleFixedCost = $this->resolveVehicleFixedCost($options);

            return $this->mergeInvalidTasks([
                'assignments' => [],
                'unassigned'  => array_column($capacityTasks, 'id'),
                'summary'     => [
                    'engine'              => 'vroom',
                    'allocation_strategy' => 'capacity_only',
                    'vehicle_packing'     => $vehiclePacking,
                    'vehicle_fixed_cost'  => $vehiclePacking === 'minimize_vehicles' ? $vehicleFixedCost : null,
                    'assigned'            => 0,
                    'unassigned'          => count($capacityTasks),
                    'unassigned_reasons'  => array_map(fn (array $task) => [
                        'order_id' => $task['id'],
                        'reason'   => 'no_available_vehicle',
                    ], $capacityTasks),
                ],
            ], $invalidTasks);
        }

        $result = $this->mapVroomResponse($this->callVroom($vroomPayload), $jobIdReverse);

        // Capacity-only solves run on a uniform placeholder matrix, so VROOM's
        // timings are meaningless here; clear them so real estimates replace them.
        $result['assignments'] = array_map(
            fn (array $assignment) => array_merge($assignment, array_fill_keys(['arrival', 'duration', 'distance', 'route_distance', 'route_duration'], null)),
            $result['assignments']
        );
        unset($result['summary']['distance'], $result['summary']['duration']);

        $result['summary'] = array_merge($result['summary'] ?? [], [
            'engine'              => 'vroom',
            'allocation_strategy' => 'capacity_only',
            'vehicle_packing'     => $this->resolveVehiclePacking($options),
            'vehicle_fixed_cost'  => $this->resolveVehiclePacking($options) === 'minimize_vehicles' ? $this->resolveVehicleFixedCost($options) : null,
        ]);

        return $this->mergeInvalidTasks($result, $invalidTasks);
    }

    protected function buildCapacityOnlyPayload(array $capacityTasks, array $vroomVehicles, array $options, array &$jobIdReverse): array
    {
        $matrixSize      = count($capacityTasks) + 1;
        $profile         = $options['profile'] ?? 'capacity_only';
        $respectCapacity = (bool) ($options['respect_capacity'] ?? true);
        $respectSkills   = (bool) ($options['respect_skills'] ?? true);
        $vehiclePacking  = $this->resolveVehiclePacking($options);
        $fixedCost       = $this->resolveVehicleFixedCost($options);

        $vroomPayload = [
            'jobs'     => [],
            'vehicles' => array_map(function (array $v) use ($profile, $respectCapacity, $respectSkills, $vehiclePacking, $fixedCost) {
                $vehicle = [
                    'id'          => crc32($v['id']),
                    'description' => json_encode(['vehicle_id' => $v['id'], 'driver_id' => $v['driver_id'] ?? null]),
                    'profile'     => $profile,
                    'start_index' => 0,
                ];

                if ($vehiclePacking === 'minimize_vehicles') {
                    $vehicle['costs'] = ['fixed' => $fixedCost];
                }

                if ($respectCapacity) {
                    $vehicle['capacity'] = $v['capacity'];
                }
                if ($respectSkills && isset($v['skills'])) {
                    $vehicle['skills'] = $v['skills'];
                }

                foreach (['time_window', 'max_tasks', 'max_travel_time'] as $key) {
                    if (isset($v[$key])) {
                        $vehicle[$key] = $v[$key];
                    }
                }

                return $vehicle;
            }, $vroomVehicles),
            'matrices' => [
                $profile => [
                    'durations' => $this->buildUniformMatrix($matrixSize),
                    'distances' => $this->buildUniformMatrix($matrixSize),
                ],
            ],
            'options' => [
                'g' => false,
            ],
        ];

        foreach ($capacityTasks as $index => $task) {
            $orderId              = $task['id'];
            $intId                = crc32($orderId);
            $jobIdReverse[$intId] = $orderId;

            $job = [
                'id'             => $intId,
                'location_index' => $index + 1,
                'description'    => $task['description'] ?? $orderId,
            ];

            if ($respectCapacity) {
                $job['delivery'] = $task['amount'] ?? [0, 0, 0, 0];
            }
            if ($respectSkills && isset($task['skills'])) {
                $job['skills'] = $task['skills'];
            }

            $this->copyTaskFields($task, $job, ['priority']);
            $vroomPayload['jobs'][] = $job;
        }

        return $vroomPayload;
    }

    protected function resolveVehiclePacking(array $options): string
    {
        $packing = strtolower((string) ($options['vehicle_packing'] ?? 'minimize_vehicles'));

        return in_array($packing, ['minimize_vehicles', 'balanced', 'none'], true)
            ? $packing
            : 'minimize_vehicles';
    }

    protected function resolveVehicleFixedCost(array $options): int
    {
        return max(0, (int) ($options['vehicle_fixed_cost'] ?? 100000));
    }

    protected function buildUniformMatrix(int $size): array
    {
        $matrix = [];

        for ($row = 0; $row < $size; $row++) {
            $matrix[$row] = [];
            for ($column = 0; $column < $size; $column++) {
                $matrix[$row][$column] = $row === $column ? 0 : 1;
            }
        }

        return $matrix;
    }

    protected function partitionRouteTasks(array $tasks): array
    {
        $routeTasks   = [];
        $invalidTasks = [];

        foreach ($tasks as $task) {
            if (!empty($task['invalid'])) {
                $invalidTasks[] = $task;
                continue;
            }

            $routeTasks[] = $task;
        }

        return [$routeTasks, $invalidTasks];
    }

    /**
     * Map a VROOM API response to the standard OrchestrationEngineInterface shape.
     *
     * @param array $jobIdReverse Map of VROOM integer job ID → order public_id
     */
    protected function mapVroomResponse(array $vroomResult, array $jobIdReverse): array
    {
        $assignments = [];
        $startTime   = now()->timestamp;

        foreach ($vroomResult['routes'] ?? [] as $route) {
            $vehicleDesc = json_decode($route['description'] ?? '{}', true);
            $vehicleId   = $vehicleDesc['vehicle_id'] ?? null;
            $driverId    = $vehicleDesc['driver_id'] ?? null;
            $sequence    = 0;

            foreach ($route['steps'] ?? [] as $step) {
                if (!in_array($step['type'], ['job', 'delivery'], true)) {
                    continue;
                }
                $orderId = $jobIdReverse[$step['id']] ?? null;
                if (!$orderId) {
                    continue;
                }
                $assignments[] = [
                    'order_id'       => $orderId,
                    'vehicle_id'     => $vehicleId,
                    'driver_id'      => $driverId,
                    'sequence'       => ++$sequence,
                    'arrival'        => $this->absoluteArrival($step['arrival'] ?? null, $startTime),
                    'duration'       => $step['duration'] ?? null,
                    'distance'       => $step['distance'] ?? null,
                    'route_distance' => $route['distance'] ?? null,
                    'route_duration' => $route['duration'] ?? null,
                    'profile'        => $vehicleDesc['profile'] ?? null,
                ];
            }
        }

        $unassigned = array_map(
            fn ($u) => $jobIdReverse[$u['id']] ?? $u['id'],
            $vroomResult['unassigned'] ?? []
        );

        return [
            'assignments' => $assignments,
            'unassigned'  => array_values(array_unique($unassigned)),
            'summary'     => array_merge(['engine' => 'vroom'], $vroomResult['summary'] ?? []),
        ];
    }

    /**
     * VROOM reports arrivals on the timeline of the time windows it was given.
     * Without absolute windows that timeline starts at 0, so small values are
     * offsets from the start of the run rather than unix timestamps.
     */
    protected function absoluteArrival($arrival, int $startTime): ?int
    {
        if ($arrival === null) {
            return null;
        }

        return $arrival < self::ABSOLUTE_TIMESTAMP_THRESHOLD ? $startTime + (int) $arrival : (int) $arrival;
    }

    protected function mapTaskToVroomJob(array $task, array &$jobIdReverse): ?array
    {
        $stop = $task['stops'][0] ?? null;
        if (!$stop || empty($stop['location'])) {
            return null;
        }

        $orderId              = $task['id'];
        $intId                = crc32($orderId);
        $jobIdReverse[$intId] = $orderId;

        $vroomJob = [
            'id'          => $intId,
            'location'    => $stop['location'],
            'description' => $task['description'] ?? $orderId,
        ];

        $this->copyTaskFields($task, $vroomJob, ['service', 'amount', 'time_windows', 'skills', 'priority']);

        return $vroomJob;
    }

    protected function mapTaskToShipment(array $task, array &$jobIdReverse): ?array
    {
        $stops = $task['stops'] ?? [];
        $first = $stops[0] ?? null;
        $last  = $stops[count($stops) - 1] ?? null;

        if (!$first || !$last || empty($first['location']) || empty($last['location'])) {
            return null;
        }

        $orderId    = $task['id'];
        $pickupId   = crc32($orderId . ':pickup');
        $deliveryId = crc32($orderId . ':delivery');

        // We only create one FleetOps assignment per order, so route pickup
        // steps are ignored while delivery and unassigned entries still map
        // back to the order public_id.
        $jobIdReverse[$pickupId]   = $orderId;
        $jobIdReverse[$deliveryId] = $orderId;

        $shipment = [
            'pickup' => [
                'id'          => $pickupId,
                'location'    => $first['location'],
                'description' => ($task['description'] ?? $orderId) . ' pickup',
            ],
            'delivery' => [
                'id'          => $deliveryId,
                'location'    => $last['location'],
                'description' => ($task['description'] ?? $orderId) . ' delivery',
            ],
        ];

        if (array_key_exists('service', $task)) {
            $shipment['delivery']['service'] = $task['service'];
        }
        if (array_key_exists('time_windows', $task)) {
            $shipment['delivery']['time_windows'] = $task['time_windows'];
        }

        $this->copyTaskFields($task, $shipment, ['amount', 'skills', 'priority']);

        return $shipment;
    }

    protected function copyTaskFields(array $task, array &$target, array $keys): void
    {
        foreach ($keys as $key) {
            if (array_key_exists($key, $task)) {
                $target[$key] = $task[$key];
            }
        }
    }

    protected function mergeInvalidTasks(array $result, array $invalidTasks): array
    {
        if (empty($invalidTasks)) {
            return $result;
        }

        $invalid = array_map(fn (array $task) => [
            'order_id' => $task['id'],
            'reason'   => $task['reason'] ?? 'Order has invalid route coordinates.',
        ], $invalidTasks);

        $result['unassigned'] = array_values(array_unique(array_merge(
            $result['unassigned'] ?? [],
            array_column($invalid, 'order_id')
        )));

        $summary             = $result['summary'] ?? [];
        $summary['invalid']  = array_values(array_merge($summary['invalid'] ?? [], $invalid));
        $result['summary']   = $summary;

        return $result;
    }

    /**
     * Several solves, answered in the order given. They are sent together (one round trip) unless a
     * subclass replaces callVroom, in which case they go through it one by one and only as far as the
     * caller reads. A failed solve yields null and is logged (one warning per batch, saying why each one
     * failed); a batch slower than VROOM_SLOW_BATCH_MS (default 5000) is logged at info.
     *
     * @param string $purpose what the batch is for, only for the log (rest, idle_vehicle)
     *
     * @return iterable<int, array|null>
     */
    protected function callVroomMany(array $payloads, string $purpose = 'batch'): iterable
    {
        $own = (new \ReflectionMethod($this, 'callVroom'))->getDeclaringClass()->getName() === self::class;
        if (!$own || count($payloads) < 2) {
            foreach ($payloads as $i => $payload) {
                try {
                    yield $this->callVroom($payload);
                } catch (\RuntimeException $e) {
                    Log::warning('[VroomOrchestrationEngine] solve failed', [
                        'purpose' => $purpose,
                        'index'   => $i,
                        'of'      => count($payloads),
                        'failure' => $this->maskSecrets(mb_substr($e->getMessage(), 0, 300)),
                        'size'    => $this->solveSize($payload),
                    ]);
                    yield null;
                }
            }

            return;
        }

        $url       = $this->vroomSolveUrl();
        $timeout   = $this->vroomTimeout();
        $started   = microtime(true);
        $responses = Http::pool(function ($pool) use ($payloads, $url, $timeout) {
            foreach ($payloads as $i => $payload) {
                $pool->as((string) $i)->timeout($timeout)->post($url, $payload);
            }
        });
        $elapsedMs = (int) round((microtime(true) - $started) * 1000);

        $answers  = [];
        $failures = [];
        foreach (array_keys($payloads) as $i) {
            $response = $responses[(string) $i] ?? null;
            if ($response instanceof \Illuminate\Http\Client\Response && $response->successful()) {
                $answers[$i] = $response->json();
                continue;
            }
            $answers[$i] = null;
            $failures[]  = ['index' => $i, 'failure' => $this->describeFailedSolve($response), 'size' => $this->solveSize($payloads[$i])];
        }

        $context = ['purpose' => $purpose, 'batch' => count($payloads), 'elapsed_ms' => $elapsedMs, 'timeout_s' => $timeout];
        if ($failures) {
            Log::warning('[VroomOrchestrationEngine] ' . count($failures) . ' of ' . count($payloads) . ' parallel solves failed', $context + ['failed' => $failures]);
        } elseif ($elapsedMs > $this->vroomSlowBatchMs()) {
            Log::info('[VroomOrchestrationEngine] slow parallel solve batch', $context);
        }

        foreach ($answers as $answer) {
            yield $answer;
        }
    }

    /** Why one solve of a batch failed: the exception (timeout, refused) or the HTTP status with VROOM's error text. */
    protected function describeFailedSolve($response): string
    {
        if ($response instanceof \Throwable) {
            return class_basename($response) . ': ' . $this->maskSecrets(mb_substr($response->getMessage(), 0, 300));
        }
        if ($response instanceof \Illuminate\Http\Client\Response) {
            $error = $response->json('error');

            return 'HTTP ' . $response->status() . ': ' . $this->maskSecrets(mb_substr(is_string($error) ? $error : $response->body(), 0, 300));
        }

        return 'no response';
    }

    /** Counts only (no coordinates, ids or addresses), so a failed solve can be sized from the log. */
    protected function solveSize(array $payload): array
    {
        $matrix = is_array($payload['matrices'] ?? null) ? reset($payload['matrices']) : null;

        return [
            'jobs'          => count($payload['jobs'] ?? []),
            'shipments'     => count($payload['shipments'] ?? []),
            'vehicles'      => count($payload['vehicles'] ?? []),
            'breaks'        => array_sum(array_map(fn ($v) => count($v['breaks'] ?? []), $payload['vehicles'] ?? [])),
            'matrix_points' => is_array($matrix) ? count($matrix['durations'] ?? []) : 0,
        ];
    }

    /** The solve URL can carry ?api_key=…; HTTP client errors repeat the URL. */
    protected function maskSecrets(string $text): string
    {
        return preg_replace('/(api_key|key|token)=[^&\s"\']+/i', '$1=***', $text);
    }

    protected function vroomTimeout(): int
    {
        return (int) env('VROOM_TIMEOUT', 30);
    }

    /** A parallel batch slower than this (ms) is logged even when every solve worked. */
    protected function vroomSlowBatchMs(): int
    {
        return (int) env('VROOM_SLOW_BATCH_MS', 5000);
    }

    protected function vroomSolveUrl(): string
    {
        $url = rtrim($this->resolveVroomBaseUri(), '/');
        if ($this->resolveVroomEndpointMode() !== 'binary') {
            $url .= '/solve';
        }
        $apiKey = $this->resolveVroomApiKey();

        return $apiKey ? $url . '?api_key=' . urlencode($apiKey) : $url;
    }

    protected function callVroom(array $vroomPayload): array
    {
        // ── Resolve connection config ─────────────────────────────────────────
        $baseUri      = $this->resolveVroomBaseUri();
        $endpointMode = $this->resolveVroomEndpointMode();
        $timeout      = $this->vroomTimeout();

        $apiKey = $this->resolveVroomApiKey();

        // Build the solve URL — append api_key as query param when present.
        $solveUrl = rtrim($baseUri, '/');
        if ($endpointMode !== 'binary') {
            $solveUrl .= '/solve';
        }
        if ($apiKey) {
            $solveUrl .= '?api_key=' . urlencode($apiKey);
        }

        // ── Call VROOM ────────────────────────────────────────────────────────
        try {
            $response = Http::timeout($timeout)->post($solveUrl, $vroomPayload);
        } catch (\Exception $e) {
            Log::error('[VroomOrchestrationEngine] HTTP request failed: ' . $e->getMessage());
            throw new \RuntimeException('VROOM allocation engine is unavailable: ' . $e->getMessage() . ' — ensure VROOM_HOST is reachable or switch to the built-in greedy engine.', 0, $e);
        }

        if (!$response->successful()) {
            throw new \RuntimeException('VROOM returned an error: HTTP ' . $response->status() . ' — ' . $response->body());
        }

        return $response->json();
    }

    protected function resolveVroomBaseUri(): string
    {
        return $this->resolveVroomSetting('api_host', config('vroom.base_uri', env('VROOM_HOST', 'https://api.verso-optim.com/vrp/v1')));
    }

    protected function resolveVroomApiKey(): ?string
    {
        return $this->resolveVroomSetting('api_key', env('VROOM_API_KEY'));
    }

    protected function resolveVroomEndpointMode(): string
    {
        return $this->resolveVroomSetting('endpoint_mode', config('vroom.endpoint_mode', env('VROOM_ENDPOINT_MODE', 'saas')));
    }

    protected function resolveVroomSetting(string $key, $default = null)
    {
        try {
            $organizationSettings = Setting::lookupForCompany($this->companyUuid ?? session('company'), 'vroom', []);
            $organizationValue    = data_get($organizationSettings, $key);
            if ($this->hasConfiguredValue($organizationValue) && $this->organizationHostAllowed($organizationSettings)) {
                return $organizationValue;
            }

            $systemValue = data_get(Setting::lookup('vroom', []), $key);
            if ($this->hasConfiguredValue($systemValue)) {
                return $systemValue;
            }
        } catch (\Throwable) {
            // Setting table may not exist in minimal installs — ignore
        }

        return $default;
    }

    /**
     * An organization override whose host the server must not call (a private,
     * loopback or metadata address) is ignored as a whole (host, key and endpoint
     * mode), so the system server is used instead.
     */
    protected function organizationHostAllowed($organizationSettings): bool
    {
        $host = data_get($organizationSettings, 'api_host');
        if (!$this->hasConfiguredValue($host)) {
            return true;
        }

        $allowPrivateHosts = filter_var(config('vroom.allow_private_hosts', env('VROOM_ALLOW_PRIVATE_HOSTS', false)), FILTER_VALIDATE_BOOLEAN);

        return HostPolicy::allows((string) $host, $allowPrivateHosts);
    }

    protected function hasConfiguredValue($value): bool
    {
        if (is_string($value)) {
            return trim($value) !== '';
        }

        return $value !== null;
    }
}
