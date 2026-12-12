<?php

use Carbon\CarbonImmutable;
use Fleetbase\FleetOps\Http\Controllers\Internal\v1\OrchestrationController;
use Fleetbase\FleetOps\Jobs\CheckGeofenceDwell;
use Fleetbase\FleetOps\Orchestration\Engines\GreedyOrchestrationEngine;
use Fleetbase\FleetOps\Orchestration\Engines\VroomOrchestrationEngine;
use Fleetbase\FleetOps\Orchestration\Support\OrchestrationPayloadBuilder;
use Fleetbase\FleetOps\Orchestration\Support\OrchestratorSettings;
use Fleetbase\FleetOps\Orchestration\Support\PlanContext;
use Fleetbase\FleetOps\Orchestration\Support\VehicleRoutingProfile;
use Fleetbase\LaravelMysqlSpatial\Types\Point;

use Fleetbase\FleetOps\Models\Order;
use Illuminate\Support\Collection;

function planTestPlace($lng, $lat)
{
    return new class($lng, $lat) {
        public $location;

        public function __construct($lng, $lat)
        {
            $this->location = new class($lng, $lat) {
                public function __construct(private $lng, private $lat)
                {
                }

                public function getLng()
                {
                    return $this->lng;
                }

                public function getLat()
                {
                    return $this->lat;
                }
            };
        }
    };
}

function planTestOrder($pickup = null, $dropoff = null, array $waypoints = []): Order
{
    $payload = new class($pickup, $dropoff, $waypoints) {
        public Collection $entities;
        public Collection $waypointMarkers;

        public function __construct(public $pickup, public $dropoff, array $waypoints)
        {
            $this->entities         = collect();
            $this->waypointMarkers  = collect($waypoints)->map(function ($place, $index) {
                return new class($place, $index) {
                    public string $public_id;
                    public string $uuid;
                    public int $order;

                    public function __construct(public $place, int $index)
                    {
                        $this->public_id = 'waypoint_' . $index;
                        $this->uuid      = 'internal-waypoint-' . $index;
                        $this->order     = $index;
                    }
                };
            });
        }

        public function relationLoaded(string $relation): bool
        {
            return $relation === 'waypointMarkers';
        }
    };

    $order            = new Order();
    $order->public_id = 'order_test';
    $order->setRelation('payload', $payload);

    return $order;
}

// F4 (fleetbase docs/routing-plan.md 9.1): plan date, shifts, depot, driving limits, truck vs auto, unroutable stops.

function planTestDb(): void
{
    $connection = new Illuminate\Database\SQLiteConnection(new PDO('sqlite::memory:'));
    $resolver   = new Illuminate\Database\ConnectionResolver(['default' => $connection, 'mysql' => $connection]);
    $resolver->setDefaultConnection('mysql');
    Illuminate\Database\Eloquent\Model::setConnectionResolver($resolver);
}

function planTestContext(string $date = '2026-12-14', ?array $depot = [100.73, 13.61], ?string $now = '2026-12-13 10:00:00', array $settings = []): PlanContext
{
    return new PlanContext(
        'Asia/Bangkok',
        CarbonImmutable::parse($date, 'Asia/Bangkok')->startOfDay(),
        array_merge(OrchestratorSettings::defaults(), $settings),
        $depot,
        $now ? CarbonImmutable::parse($now, 'Asia/Bangkok') : null
    );
}

function planTestVehicle(array $attributes = [], $driver = null)
{
    $vehicle = new class extends Fleetbase\FleetOps\Models\Vehicle {
        public $timestamps = false;
    };
    $vehicle->setRawAttributes(array_merge(['uuid' => 'v-' . uniqid(), 'public_id' => 'vehicle_' . uniqid(), 'return_to_depot' => 1], $attributes), true);
    $vehicle->setRelation('driver', $driver);

    return $vehicle;
}

function planTestDriver(array $shifts = [], array $attributes = [])
{
    $driver = new class extends Fleetbase\FleetOps\Models\Driver {
        public $timestamps = false;
    };
    $driver->setRawAttributes(array_merge(['uuid' => 'd-' . uniqid(), 'public_id' => 'driver_' . uniqid()], $attributes), true);
    $driver->setRelation('scheduleItems', collect(array_map(function ($s) {
        $item = new Fleetbase\Models\ScheduleItem();
        $item->setRawAttributes(['uuid' => uniqid(), 'start_at' => $s[0], 'end_at' => $s[1], 'status' => $s[2] ?? 'scheduled'], true);

        return $item;
    }, $shifts)));

    return $driver;
}

test('vehicles from 6 wheels route as truck, smaller as auto', function () {
    expect(VehicleRoutingProfile::for(['class' => '6 ล้อ']))->toBe('truck')
        ->and(VehicleRoutingProfile::for(['class' => '18 ล้อ (เทรลเลอร์)']))->toBe('truck')
        ->and(VehicleRoutingProfile::for(['class' => '4 ล้อจัมโบ้']))->toBe('auto')
        ->and(VehicleRoutingProfile::for(['meta' => ['wheels' => 10]]))->toBe('truck')
        ->and(VehicleRoutingProfile::for(['meta' => json_encode(['wheels' => 4])]))->toBe('auto')
        ->and(VehicleRoutingProfile::for(['gvwr' => 11000]))->toBe('truck')
        ->and(VehicleRoutingProfile::for(['type' => 'tanker']))->toBe('truck')
        ->and(VehicleRoutingProfile::for(['type' => 'truck']))->toBe('auto')
        ->and(VehicleRoutingProfile::for([]))->toBe('auto');
});

test('the 06:00 Thai shift belongs to its own local day, overnight shifts count, and a scheduled driver without a shift is out', function () {
    planTestDb();
    $plan = planTestContext();
    // 06:00–15:00 Bangkok on 14 Dec is 23:00 UTC on 13 Dec
    $early = planTestDriver([['2026-12-13 23:00:00', '2026-12-14 08:00:00']]);
    $hours = $plan->vehicleWindow(planTestVehicle(), $early);
    expect($hours['source'])->toBe('shift')
        ->and($hours['window'])->toBe([CarbonImmutable::parse('2026-12-14 06:00', 'Asia/Bangkok')->getTimestamp(), CarbonImmutable::parse('2026-12-14 15:00', 'Asia/Bangkok')->getTimestamp()]);

    // overnight shift from the evening before reaches into the plan day
    $night = planTestDriver([['2026-12-13 15:00:00', '2026-12-14 01:00:00']]);
    expect($plan->vehicleWindow(planTestVehicle(), $night)['source'])->toBe('shift');

    // shift on another day only, or cancelled: not available
    $other = planTestDriver([['2026-12-15 01:00:00', '2026-12-15 10:00:00'], ['2026-12-14 01:00:00', '2026-12-14 10:00:00', 'cancelled']]);
    expect($plan->vehicleWindow(planTestVehicle(), $other))->toMatchArray(['window' => null, 'reason' => 'no_shift']);

    // no schedule at all: the default hours 08:00–18:00
    $free = planTestDriver([]);
    expect($plan->vehicleWindow(planTestVehicle(), $free))->toMatchArray([
        'source' => 'default',
        'window' => [CarbonImmutable::parse('2026-12-14 08:00', 'Asia/Bangkok')->getTimestamp(), CarbonImmutable::parse('2026-12-14 18:00', 'Asia/Bangkok')->getTimestamp()],
    ]);
});

test('fixed hours stored as time strings work, overnight hours end the next morning, and today starts no earlier than now', function () {
    $plan   = planTestContext();
    $window = $plan->vehicleWindow(planTestVehicle(['time_window_start' => '22:00:00', 'time_window_end' => '06:00:00']))['window'];
    expect($window[1] - $window[0])->toBe(8 * 3600);

    $today = planTestContext('2026-12-13', null, '2026-12-13 10:00:00');
    expect($today->vehicleWindow(planTestVehicle())['window'][0])->toBe(CarbonImmutable::parse('2026-12-13 10:00', 'Asia/Bangkok')->getTimestamp());

    $late = planTestContext('2026-12-13', null, '2026-12-13 19:00:00');
    expect($late->vehicleWindow(planTestVehicle()))->toMatchArray(['window' => null, 'reason' => 'no_time_left']);

    expect(OrchestrationPayloadBuilder::fixedHoursWindow('08:00:00', '17:00:00'))->toHaveCount(2)
        ->and(OrchestrationPayloadBuilder::fixedHoursWindow('bad', '17:00'))->toBeNull();
});

test('next-day plans start and end at the company depot; today a vehicle starts where it is', function () {
    $here    = new Point(13.75, 100.50);
    $vehicle = planTestVehicle(['location' => $here]);

    expect(planTestContext()->startFor($vehicle))->toBe([100.73, 13.61])
        ->and(planTestContext()->endFor($vehicle, [100.5, 13.75]))->toBe([100.73, 13.61]);

    $today = planTestContext('2026-12-13');
    expect($today->startFor($vehicle))->toBe([100.50, 13.75])
        ->and($today->endFor($vehicle, [100.50, 13.75]))->toBe([100.73, 13.61])
        ->and(planTestContext('2026-12-14', null)->startFor($vehicle))->toBe([100.50, 13.75]);
});

test('plan vehicles carry profile, daily driving limit, depot, and blank capacity as no limit with a warning', function () {
    planTestDb();
    $plan  = planTestContext();
    $six   = planTestVehicle(['class' => '6 ล้อ', 'payload_capacity' => 5500, 'payload_capacity_volume' => 28, 'payload_capacity_pallets' => 0, 'payload_capacity_parcels' => 100]);
    $blank = planTestVehicle(['class' => 'กระบะ']);
    $busy  = planTestVehicle([], planTestDriver([['2026-12-16 01:00:00', '2026-12-16 10:00:00']], ['max_travel_time' => 5 * 3600]));
    $short = planTestVehicle([], planTestDriver([], ['max_travel_time' => 5 * 3600]));

    $built = OrchestrationPayloadBuilder::buildPlanVehicles(collect([$six, $blank, $busy, $short]), $plan);

    expect($built['vehicles'])->toHaveCount(3)
        ->and($built['vehicles'][0])->toMatchArray(['profile' => 'truck', 'max_travel_time' => 8 * 3600, 'start' => [100.73, 13.61], 'end' => [100.73, 13.61], 'capacity' => [5500, 28000, 0, 100]])
        ->and($built['vehicles'][1]['profile'])->toBe('auto')
        ->and($built['vehicles'][1]['capacity'][0])->toBe(OrchestrationPayloadBuilder::NO_LIMIT)
        ->and($built['vehicles'][2]['max_travel_time'])->toBe(5 * 3600)
        ->and($built['excluded'][0]['reason'])->toBe('no_shift')
        ->and($built['warnings'][0])->toMatchArray(['code' => 'vehicle_capacity_blank', 'fields' => ['weight', 'volume', 'pallets', 'parcels']]);
});

test('a rest is due before continuous driving can reach the limit, and driving stretches are read from the route', function () {
    $plan   = planTestContext();
    $window = [0, 10 * 3600];
    $rest   = $plan->breakAfter(1, 0, $window);

    // latest start 3.5 h (4 h limit - 30 min rest), window one hour wide
    expect($rest)->toMatchArray(['service' => 1800, 'time_windows' => [[2.5 * 3600, 3.5 * 3600]]])
        ->and($plan->breakAfter(1, 0, [0, 3 * 3600]))->toBeNull();

    $route = ['steps' => [
        ['type' => 'start', 'arrival' => 0, 'duration' => 0],
        ['type' => 'job', 'arrival' => 3600, 'duration' => 3000],
        ['type' => 'break', 'arrival' => 12000, 'duration' => 11000, 'service' => 1800],
        ['type' => 'job', 'arrival' => 20000, 'duration' => 16000],
        ['type' => 'end', 'arrival' => 30000, 'duration' => 26000],
    ]];
    expect(PlanContext::drivingStretches($route))->toBe(['stretches' => [11000, 15000], 'longest' => 15000, 'total' => 26000, 'rests' => [13800]]);
});

test('a point off the road network is found from the distance table, single empty cells are not', function () {
    $engine = new VroomOrchestrationEngine();
    $find   = new ReflectionMethod($engine, 'unroutableIndexes');
    $fill   = new ReflectionMethod($engine, 'fillUnroutable');
    $find->setAccessible(true);
    $fill->setAccessible(true);

    // point 3 is off the network; the single empty cell 1 → 2 is just one unroutable pair
    $durations = [
        [0, 10, 20, null, 40],
        [10, 0, null, null, 50],
        [20, 30, 0, null, 60],
        [null, null, null, 0, null],
        [40, 50, 60, null, 0],
    ];
    $tables = ['truck' => ['durations' => $durations, 'distances' => $durations]];

    expect(array_keys($find->invoke($engine, $tables)))->toBe([3]);
    $filled = $fill->invoke($engine, $tables);
    expect($filled['truck']['durations'][1][2])->toBe(30 * 86400)
        ->and($filled['truck']['durations'][3][3])->toBe(0);
});

test('unassigned orders get the first rule no vehicle can meet', function () {
    $engine   = new VroomOrchestrationEngine();
    $diagnose = new ReflectionMethod($engine, 'diagnose');
    $diagnose->setAccessible(true);

    $fleet = [['id' => 'v1', 'profile' => 'auto', 'start' => [0, 0], 'end' => [0, 0], 'capacity' => [1000, 0, 0, 100], 'time_window' => [0, 36000], 'max_travel_time' => 28800]];
    $task  = fn (array $extra) => array_merge(['id' => 'o', 'stops' => [['location' => [0, 0]], ['location' => [1, 1]]], 'amount' => [10, 0, 0, 1]], $extra);
    $locate = fn (array $p) => $p === [0, 0] ? 0 : 1;
    $tables = ['tables' => ['auto' => ['durations' => [[0, 20000], [20000, 0]]]], 'locate' => $locate];

    expect($diagnose->invoke($engine, $task(['skills' => [7]]), $fleet, null))->toBe('skills')
        ->and($diagnose->invoke($engine, $task(['amount' => [5000, 0, 0, 1]]), $fleet, null))->toBe('capacity')
        ->and($diagnose->invoke($engine, $task(['time_windows' => [[40000, 50000]]]), $fleet, null))->toBe('time_window')
        ->and($diagnose->invoke($engine, $task([]), $fleet, $tables))->toBe('driving_limit')
        ->and($diagnose->invoke($engine, $task([]), $fleet, null))->toBe('no_vehicle_time');
});

test('results of several plan days are merged; a fallback on any day marks the run', function () {
    $merged = OrchestrationController::mergeDayResults([
        '2026-12-14' => ['assignments' => [['order_id' => 'a', 'plan_date' => '2026-12-14']], 'unassigned' => ['x'], 'summary' => ['engine' => 'vroom', 'assigned' => 1, 'unassigned_reasons' => [['order_id' => 'x', 'reason' => 'capacity']]]],
        '2026-12-15' => ['assignments' => [['order_id' => 'b', 'plan_date' => '2026-12-15']], 'unassigned' => [], 'warning' => 'greedy used', 'summary' => ['engine' => 'greedy', 'requested_engine' => 'vroom', 'fallback_reason' => 'down', 'assigned' => 1]],
    ]);

    expect(array_column($merged['assignments'], 'order_id'))->toBe(['a', 'b'])
        ->and($merged['unassigned'])->toBe(['x'])
        ->and($merged['summary'])->toMatchArray(['assigned' => 2, 'engine' => 'greedy', 'requested_engine' => 'vroom', 'plan_dates' => ['2026-12-14', '2026-12-15']])
        ->and($merged['summary']['unassigned_reasons'])->toHaveCount(1)
        ->and($merged['warning'])->toBe('2026-12-15: greedy used');

    $single = ['assignments' => [], 'unassigned' => [], 'summary' => ['engine' => 'vroom']];
    expect(OrchestrationController::mergeDayResults(['2026-12-14' => $single]))->toBe($single);
});

test('orders are grouped by their local date in the company time zone', function () {
    $order = fn ($at) => (object) ['time_window_start' => $at, 'scheduled_at' => null];
    $days  = PlanContext::groupOrdersByDay(collect([
        $order('2026-12-13 23:30:00'), // 06:30 on 14 Dec in Bangkok
        $order('2026-12-14 03:00:00'),
        $order('2026-12-14 18:00:00'), // 01:00 on 15 Dec
        (object) ['time_window_start' => null, 'scheduled_at' => null],
    ]), 'Asia/Bangkok');

    expect(array_keys($days))->toBe(['2026-12-14', '2026-12-15'])
        ->and($days['2026-12-14'])->toHaveCount(3);
});

test('the fallback greedy keeps capacity and the daily driving limit and gives reasons', function () {
    $plan  = planTestContext();
    $order = function (string $id, float $lng, float $lat, float $kg) {
        $o            = planTestOrder(planTestPlace(100.73, 13.61), planTestPlace($lng, $lat));
        $o->public_id = $id;
        $o->payload->entities = collect([(object) ['weight' => $kg, 'weight_unit' => 'kg']]);

        return $o;
    };
    $small = planTestVehicle(['public_id' => 'vehicle_small', 'payload_capacity' => 1000, 'payload_capacity_volume' => 10, 'payload_capacity_pallets' => 0, 'payload_capacity_parcels' => 100]);

    $result = (new GreedyOrchestrationEngine())->allocate(collect([
        $order('order_near', 100.60, 13.70, 400),
        $order('order_near2', 100.61, 13.71, 500),
        $order('order_heavy', 100.60, 13.70, 5000),
        $order('order_full', 100.62, 13.72, 300),
        $order('order_far', 98.98, 18.79, 100), // Chiang Mai: far beyond 8 h there and back
    ]), collect([$small]), ['plan_context' => $plan, 'allow_multi_order' => true]);

    $reasons = collect($result['summary']['unassigned_reasons'])->pluck('reason', 'order_id')->all();
    expect(array_column($result['assignments'], 'order_id'))->toBe(['order_near', 'order_near2'])
        ->and($reasons)->toBe(['order_heavy' => 'capacity', 'order_full' => 'no_vehicle_time', 'order_far' => 'driving_limit'])
        ->and($result['assignments'][0]['plan_date'])->toBe('2026-12-14');
});

test('the dwell check goes to the configured geofence queue', function () {
    config(['fleetops.geofence.queue' => 'candidate-geofence']);
    expect((new CheckGeofenceDwell('d', 'g', 'zone'))->queue)->toBe('candidate-geofence');

    config(['fleetops.geofence.queue' => 'geofence']);
    expect((new CheckGeofenceDwell('d', 'g', 'zone'))->queue)->toBe('geofence');
});

test('a route over the continuous limit is re-solved with rests; orders that no longer fit go to an idle vehicle', function () {
    $route = fn (string $vehicle, int $id, array $legs, array $breaks = []) => [
        'vehicle'     => $id,
        'description' => json_encode(['vehicle_id' => $vehicle]),
        'steps'       => array_merge(
            [['type' => 'start', 'arrival' => 0, 'duration' => 0]],
            array_map(fn ($leg) => ['type' => $leg[0], 'id' => $leg[1] ?? null, 'arrival' => 0, 'duration' => $leg[2]], $legs),
        ),
    ];
    $engine = new class extends VroomOrchestrationEngine {
        public array $answers  = [];
        public array $requests = [];

        protected function callVroom(array $payload): array
        {
            $this->requests[] = $payload;

            return array_shift($this->answers);
        }
    };
    // vehicle 1 (vehicle_big) drives 7 h without a rest; vehicle 2 (vehicle_idle) is unused
    $result = ['routes' => [$route('vehicle_big', 1, [['delivery', 11, 3 * 3600], ['delivery', 12, 7 * 3600], ['end', null, 7 * 3600]])], 'unassigned' => []];
    $payload = [
        'vehicles'  => [['id' => 1, 'time_window' => [0, 36000]], ['id' => 2, 'time_window' => [0, 36000]]],
        'shipments' => [['pickup' => ['id' => 21], 'delivery' => ['id' => 11]], ['pickup' => ['id' => 22], 'delivery' => ['id' => 12]]],
        'options'   => ['g' => false],
    ];
    $engine->answers = [
        // 1 strict rest: compliant but order 12 left out
        ['routes' => [$route('vehicle_big', 1, [['delivery', 11, 3 * 3600], ['break', 1, 3 * 3600], ['end', null, 6 * 3600]])], 'unassigned' => [['id' => 12], ['id' => 22]]],
        // 1 relaxed rest: keeps both but still 4.5 h in one stretch -> rejected
        ['routes' => [$route('vehicle_big', 1, [['delivery', 11, 2 * 3600], ['break', 1, 2 * 3600], ['delivery', 12, 6.5 * 3600], ['end', null, 7 * 3600]])], 'unassigned' => []],
        // 2 rests strict / relaxed: VROOM errors
        null, null,
        // second pass on the idle vehicle: order 12 with one rest
        ['routes' => [$route('vehicle_idle', 2, [['pickup', 22, 0], ['break', 1, 2 * 3600], ['delivery', 12, 3.5 * 3600], ['end', null, 5 * 3600]])], 'unassigned' => []],
    ];
    $engine->answers = array_map(fn ($a) => $a ?? ['routes' => [], 'unassigned' => [['id' => 11]]], $engine->answers);

    $context = [];
    $method  = new ReflectionMethod($engine, 'enforceContinuousDriving');
    $method->setAccessible(true);
    $out = $method->invokeArgs($engine, [$result, $payload, planTestContext(), &$context]);

    expect(array_column($out['routes'], 'vehicle'))->toBe([1, 2])
        ->and($out['unassigned'])->toBe([])
        ->and($context['_rest_dropped_ids'])->toBe([])
        ->and($context['rest_second_pass'])->toBe(['placed' => 2, 'vehicles' => 1])
        ->and($context['driving']['vehicle_big'])->toMatchArray(['longest_stretch_seconds' => 3 * 3600, 'rests' => 1])
        ->and($context['driving']['vehicle_idle']['longest_stretch_seconds'])->toBeLessThanOrEqual(4 * 3600)
        ->and($context)->not->toHaveKey('driving_violations')
        // every rest re-solve sends one vehicle; the second pass offers only the dropped shipment to the idle one
        ->and(count($engine->requests[0]['vehicles']))->toBe(1)
        ->and(array_column(end($engine->requests)['vehicles'], 'id'))->toBe([2])
        ->and(count(end($engine->requests)['shipments']))->toBe(1);
});

test('greedy plans a rest when continuous driving reaches the limit, and its arrivals and totals use the same estimate', function () {
    planTestDb();
    // 10 h a day so a long single trip is allowed; 4 h continuous then a 30 min rest
    $plan = planTestContext('2026-12-14', [100.73, 13.61], '2026-12-13 10:00:00', ['max_driving_seconds_per_day' => 36000, 'default_shift_end' => '23:00']);
    $far  = planTestOrder(planTestPlace(100.73, 13.61), planTestPlace(101.30, 14.70)); // ~4.5 h each way (straight-line estimate)
    $far->public_id = 'order_far';
    $truck = planTestVehicle(['public_id' => 'vehicle_truck', 'payload_capacity' => 5000, 'payload_capacity_volume' => 30, 'payload_capacity_pallets' => 0, 'payload_capacity_parcels' => 100]);

    $engine = new GreedyOrchestrationEngine();
    $result = $engine->allocate(collect([$far]), collect([$truck]), ['plan_context' => $plan]);
    $a      = $result['assignments'][0];
    $leg    = (new ReflectionMethod($engine, 'seconds'))->invoke($engine, [100.73, 13.61], [101.30, 14.70]);
    $start  = CarbonImmutable::parse('2026-12-14 08:00', 'Asia/Bangkok')->getTimestamp();
    $driving = $result['summary']['driving']['vehicle_truck'];

    expect($leg)->toBeGreaterThan(4 * 3600)
        // one rest on the way out: arrival = start + leg + 30 min
        ->and($a['arrival'])->toBe($start + $leg + 1800)
        ->and($a['duration'])->toBe($leg)
        // the route is there and back; the totals shown are those the 10 h check used
        ->and($a['route_duration'])->toBe(2 * $leg)
        ->and($result['summary']['duration'])->toBe(2 * $leg)
        ->and($result['summary']['distance'])->toBe($a['route_distance'])
        ->and($driving['longest_stretch_seconds'])->toBeLessThanOrEqual(4 * 3600)
        ->and($driving['rests'])->toBeGreaterThanOrEqual(2);
});

test('greedy says an order is over the daily limit only when no empty vehicle could drive it', function () {
    planTestDb();
    $plan  = planTestContext();
    $order = function (string $id, float $lng, float $lat) {
        $o            = planTestOrder(planTestPlace(100.73, 13.61), planTestPlace($lng, $lat));
        $o->public_id = $id;

        return $o;
    };
    $vehicle = planTestVehicle(['public_id' => 'vehicle_one', 'payload_capacity' => 5000, 'payload_capacity_volume' => 30, 'payload_capacity_pallets' => 0, 'payload_capacity_parcels' => 100]);

    $result  = (new GreedyOrchestrationEngine())->allocate(collect([
        $order('order_mid', 100.85, 14.52),  // ~3.3 h each way: fits alone, uses most of the 8 h
        $order('order_mid2', 100.70, 12.70), // south, ~3.3 h from the depot: an empty vehicle could, this one cannot
        $order('order_cm', 98.98, 18.79),    // Chiang Mai: no vehicle could within 8 h
    ]), collect([$vehicle]), ['plan_context' => $plan, 'allow_multi_order' => true]);
    $reasons = collect($result['summary']['unassigned_reasons'])->pluck('reason', 'order_id')->all();

    expect(array_column($result['assignments'], 'order_id'))->toBe(['order_mid'])
        ->and($reasons)->toBe(['order_mid2' => 'no_vehicle_time', 'order_cm' => 'driving_limit']);
});

test('VROOM summary totals come from the final routes', function () {
    $engine = new VroomOrchestrationEngine();
    $totals = new ReflectionMethod($engine, 'totalsFromRoutes');
    $totals->setAccessible(true);
    $out = $totals->invoke($engine, [
        'routes'     => [['distance' => 132000, 'duration' => 14000, 'service' => 600], ['distance' => 315000, 'duration' => 17200, 'service' => 600]],
        'unassigned' => [],
        'summary'    => ['distance' => 941000, 'duration' => 1, 'cost' => 7, 'routes' => 1],
    ]);

    expect($out['summary'])->toMatchArray(['distance' => 447000, 'duration' => 31200, 'service' => 1200, 'routes' => 2, 'cost' => 7]);
});
