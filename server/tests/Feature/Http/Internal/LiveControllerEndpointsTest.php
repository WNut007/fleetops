<?php

use Fleetbase\FleetOps\Http\Controllers\Internal\v1\FleetController;
use Fleetbase\FleetOps\Http\Controllers\Internal\v1\LiveController;
use Fleetbase\FleetOps\Http\Resources\v1\Driver as DriverResource;
use Fleetbase\FleetOps\Http\Resources\v1\Index\Order as OrderIndexResource;
use Fleetbase\FleetOps\Models\Fleet;
use Fleetbase\FleetOps\Models\Place;
use Illuminate\Database\ConnectionResolver;
use Illuminate\Database\Eloquent\Model as EloquentModel;
use Illuminate\Database\SQLiteConnection;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;

/**
 * Covers the LiveController map endpoints against SQLite with a tagged-cache
 * fake: active-order coordinates, active routes with the nested order
 * constraints, the live order query, viewport-bounded driver/vehicle
 * listings with spatial location guards, and filtered places.
 */
class FleetOpsLiveEndpointsTaggedCache
{
    public function remember(string $key, int $ttl, Closure $callback): mixed
    {
        return $callback();
    }

    public function get(string $key, mixed $default = null): mixed
    {
        return is_callable($default) ? $default() : $default;
    }

    public function put(...$arguments): bool
    {
        return true;
    }

    public function forever(...$arguments): bool
    {
        return true;
    }

    public function forget(string $key): bool
    {
        return true;
    }

    public function flush(): bool
    {
        return true;
    }
}

class FleetOpsLiveEndpointsCacheFake
{
    public function tags(array $tags): FleetOpsLiveEndpointsTaggedCache
    {
        return new FleetOpsLiveEndpointsTaggedCache();
    }

    public function get(string $key, mixed $default = null): mixed
    {
        return $default;
    }

    public function increment(string $key): int
    {
        return 1;
    }
}

function fleetopsLiveEndpointsPermissionMacro(): void
{
    $reflection = new ReflectionClass(Illuminate\Database\Eloquent\Builder::class);
    $property   = $reflection->getProperty('macros');
    $macros     = $property->getValue();

    $macros['applyDirectivesForPermissions'] = function (string|array $names = []) {
        return $this;
    };

    $property->setValue(null, $macros);
}

function fleetopsLiveEndpointsBoot(): SQLiteConnection
{
    $pdo = new PDO('sqlite::memory:');
    $pdo->sqliteCreateFunction('CONCAT', fn (...$values) => implode('', array_map(fn ($value) => $value ?? '', $values)));
    $pdo->sqliteCreateFunction('ST_X', fn ($value) => 0.5);
    $pdo->sqliteCreateFunction('ST_Y', fn ($value) => 0.5);
    $pdo->sqliteCreateFunction('ST_GeomFromText', fn ($wkt, $srid = 0, $axisOrder = null) => $wkt);
    $pdo->sqliteCreateFunction('ST_PointFromText', fn ($wkt, $srid = 0, $axisOrder = null) => $wkt);
    $connection = new SQLiteConnection($pdo);
    $resolver   = new ConnectionResolver(['default' => $connection, 'mysql' => $connection]);
    $resolver->setDefaultConnection('mysql');
    EloquentModel::setConnectionResolver($resolver);
    app()->instance('db', new class($connection) {
        public function __construct(public SQLiteConnection $c)
        {
        }

        public function connection($name = null): SQLiteConnection
        {
            return $this->c;
        }

        public function __call($method, $arguments)
        {
            return $this->c->{$method}(...$arguments);
        }
    });
    Illuminate\Support\Facades\DB::clearResolvedInstance('db');

    fleetopsLiveEndpointsPermissionMacro();
    Cache::swap(new FleetOpsLiveEndpointsCacheFake());

    $schema = $connection->getSchemaBuilder();
    $tables = [
        'orders'            => ['uuid', 'public_id', 'company_uuid', 'payload_uuid', 'tracking_number_uuid', 'driver_assigned_uuid', 'status', 'type', 'meta', 'scheduled_at', 'dispatched', 'adhoc', 'internal_id', 'created_by_uuid'],
        'payloads'          => ['uuid', 'public_id', 'company_uuid', 'pickup_uuid', 'dropoff_uuid', 'return_uuid', 'current_waypoint_uuid', 'meta'],
        'places'            => ['uuid', 'public_id', 'company_uuid', 'name', 'street1', 'city', 'country', 'location', 'meta', 'type', 'owner_uuid'],
        'waypoints'         => ['uuid', 'public_id', 'company_uuid', 'payload_uuid', 'place_uuid', 'tracking_number_uuid', 'order_id', 'order', 'type'],
        'routes'            => ['uuid', 'public_id', 'company_uuid', 'order_uuid', 'details'],
        'tracking_numbers'  => ['uuid', 'public_id', 'company_uuid', 'tracking_number', 'owner_uuid', 'owner_type'],
        'tracking_statuses' => ['uuid', 'public_id', 'company_uuid', 'code', 'tracking_number_uuid', 'status', 'details'],
        'drivers'           => ['uuid', 'public_id', 'company_uuid', 'user_uuid', 'vehicle_uuid', 'current_job_uuid', 'status', 'online', 'location', 'heading', 'speed', 'altitude'],
        'users'             => ['uuid', 'public_id', 'company_uuid', 'name', 'phone', 'email', 'status', 'type', 'avatar_uuid'],
        'vehicles'          => ['uuid', 'public_id', 'company_uuid', 'vendor_uuid', 'photo_uuid', 'name', 'display_name', 'plate_number', 'serial_number', 'fuel_card_number', 'vin', 'vin_data', 'make', 'model', 'year', 'trim', 'class', 'color', 'call_sign', 'specs', 'telematics', 'status', 'online', 'location', 'meta', 'avatar_url', 'internal_id', 'speed', 'heading', 'altitude'],
        'devices'           => ['uuid', 'public_id', 'company_uuid', 'device_id', 'device_type', 'device_provider', 'owner_uuid', 'owner_type', 'attachable_uuid', 'attachable_type', 'status'],
        'assets'            => ['uuid', 'public_id', 'company_uuid', 'asset_class', 'name', 'display_name', 'type', 'plate_number', 'status', 'last_online_at', 'online'],
        'asset_connections' => ['uuid', 'public_id', 'company_uuid', 'connector_type', 'connector_uuid', 'connected_type', 'connected_uuid', 'active_connected_uuid', 'active_connector_position', 'relationship_type', 'position', 'connected_at', 'disconnected_at', 'source'],
        'vendors'           => ['uuid', 'public_id', 'company_uuid', 'name'],
        'files'             => ['uuid', 'public_id', 'company_uuid', 'type', 'path', 'disk'],
        'entities'          => ['uuid', 'public_id', 'company_uuid', 'payload_uuid', 'name', 'type'],
    ];
    foreach ($tables as $table => $columns) {
        $schema->create($table, function ($blueprint) use ($columns) {
            $blueprint->increments('id');
            foreach ($columns as $column) {
                $blueprint->string($column)->nullable();
            }
            $blueprint->timestamps();
            $blueprint->timestamp('deleted_at')->nullable();
        });
    }

    session(['company' => 'company-1']);

    return $connection;
}

function fleetopsLiveEndpointsWkb(float $latitude, float $longitude): string
{
    // SRID prefix + little-endian WKB point — long enough to trigger the
    // spatial trait's fromWKB hydration into a real Point instance.
    return pack('V', 0) . pack('C', 1) . pack('V', 1) . pack('d', $longitude) . pack('d', $latitude);
}

function fleetopsLiveEndpointsSeedOrder(SQLiteConnection $connection): void
{
    $connection->table('places')->insert([
        ['uuid' => 'place-p', 'company_uuid' => 'company-1', 'name' => 'Pickup', 'location' => fleetopsLiveEndpointsWkb(1.30, 103.80)],
        ['uuid' => 'place-d', 'company_uuid' => 'company-1', 'name' => 'Dropoff', 'location' => fleetopsLiveEndpointsWkb(1.35, 103.85)],
    ]);
    $connection->table('users')->insert(['uuid' => 'user-1', 'company_uuid' => 'company-1', 'name' => 'Driver One']);
    $connection->table('drivers')->insert(['uuid' => 'driver-1', 'company_uuid' => 'company-1', 'user_uuid' => 'user-1', 'online' => '1']);
    $connection->table('payloads')->insert(['uuid' => 'payload-1', 'company_uuid' => 'company-1', 'pickup_uuid' => 'place-p', 'dropoff_uuid' => 'place-d']);
    $connection->table('tracking_numbers')->insert(['uuid' => 'tn-1', 'company_uuid' => 'company-1', 'tracking_number' => 'TRK-1', 'owner_uuid' => 'order-1']);
    $connection->table('tracking_statuses')->insert(['uuid' => 'ts-1', 'company_uuid' => 'company-1', 'code' => 'CREATED', 'tracking_number_uuid' => 'tn-1']);
    $connection->table('orders')->insert([
        'uuid'                 => 'order-1',
        'public_id'            => 'order_live',
        'company_uuid'         => 'company-1',
        'payload_uuid'         => 'payload-1',
        'tracking_number_uuid' => 'tn-1',
        'driver_assigned_uuid' => 'driver-1',
        'status'               => 'driver_enroute',
    ]);
    $connection->table('routes')->insert(['uuid' => 'route-1', 'company_uuid' => 'company-1', 'order_uuid' => 'order-1']);
}

test('coordinates lists destinations for active orders', function () {
    $connection = fleetopsLiveEndpointsBoot();
    fleetopsLiveEndpointsSeedOrder($connection);

    $response = (new LiveController())->coordinates();

    expect($response)->toBeInstanceOf(JsonResponse::class)
        ->and(count($response->getData(true)))->toBe(1);
});

test('routes lists routes with active driver assigned orders', function () {
    $connection = fleetopsLiveEndpointsBoot();
    fleetopsLiveEndpointsSeedOrder($connection);

    $response = (new LiveController())->routes();
    expect($response)->toBeInstanceOf(JsonResponse::class)
        ->and($response->getData(true))->toHaveCount(1);

    // Orders without an assigned driver drop the route from the feed
    $connection->table('orders')->where('uuid', 'order-1')->update(['driver_assigned_uuid' => null]);
    expect((new LiveController())->routes()->getData(true))->toHaveCount(0);
});

test('orders returns the live order query collection', function () {
    $connection = fleetopsLiveEndpointsBoot();
    fleetopsLiveEndpointsSeedOrder($connection);

    $collection = (new LiveController())->orders(Request::create('/x', 'GET', ['active' => '1']));
    expect($collection->count())->toBe(1);

    // Excluded public ids are filtered out
    $excluded = (new LiveController())->orders(Request::create('/x', 'GET', ['exclude' => ['order_live']]));
    expect($excluded->count())->toBe(0);
});

test('drivers and vehicles list located records within viewport bounds', function () {
    $connection = fleetopsLiveEndpointsBoot();
    $connection->table('users')->insert(['uuid' => 'user-1', 'company_uuid' => 'company-1', 'name' => 'Driver One']);
    $connection->table('drivers')->insert([
        ['uuid' => 'driver-1', 'company_uuid' => 'company-1', 'user_uuid' => 'user-1', 'online' => '1', 'location' => 'POINT(1 1)'],
        ['uuid' => 'driver-2', 'company_uuid' => 'company-1', 'user_uuid' => 'user-1', 'online' => '1', 'location' => null],
    ]);
    $connection->table('vehicles')->insert(['uuid' => 'vehicle-1', 'company_uuid' => 'company-1', 'name' => 'Truck', 'location' => 'POINT(1 1)']);
    $connection->table('assets')->insert([
        ['uuid' => 'trailer-1', 'company_uuid' => 'company-1', 'asset_class' => 'trailer', 'name' => 'Reefer 12', 'type' => 'reefer', 'plate_number' => 'TRL-12', 'status' => 'in_use'],
        ['uuid' => 'trailer-2', 'company_uuid' => 'company-1', 'asset_class' => 'trailer', 'name' => 'Flatbed 3', 'type' => 'flatbed', 'plate_number' => null, 'status' => 'available'],
    ]);
    $connection->table('asset_connections')->insert([
        // Active towing connection: appears on the vehicle's map popover.
        ['uuid' => 'connection-1', 'company_uuid' => 'company-1', 'connector_type' => 'Fleetbase\\FleetOps\\Models\\Vehicle', 'connector_uuid' => 'vehicle-1', 'connected_type' => 'Fleetbase\\FleetOps\\Models\\Trailer', 'connected_uuid' => 'trailer-1', 'active_connected_uuid' => 'trailer-1', 'relationship_type' => 'towing', 'position' => '1', 'connected_at' => '2026-09-01 08:00:00', 'source' => 'manual'],
        // Ended connection: history only, never surfaced as a current trailer.
        ['uuid' => 'connection-2', 'company_uuid' => 'company-1', 'connector_type' => 'Fleetbase\\FleetOps\\Models\\Vehicle', 'connector_uuid' => 'vehicle-1', 'connected_type' => 'Fleetbase\\FleetOps\\Models\\Trailer', 'connected_uuid' => 'trailer-2', 'relationship_type' => 'towing', 'position' => '1', 'connected_at' => '2026-08-01 08:00:00', 'disconnected_at' => '2026-08-02 08:00:00', 'source' => 'manual'],
    ]);

    $drivers = (new LiveController())->drivers(Request::create('/x', 'GET'));
    expect($drivers->count())->toBe(1);

    // Bounded requests apply the viewport constraint. SQLite binds the
    // normalized float bounds as TEXT, and REAL-vs-TEXT comparisons never
    // match — the viewport clause executes but filters everything here.
    $bounded = (new LiveController())->drivers(Request::create('/x', 'GET', ['bounds' => [0, 0, 1, 1], 'limit' => 10]));
    expect($bounded->count())->toBe(0);

    $vehicles = (new LiveController())->vehicles(Request::create('/x', 'GET'));
    expect($vehicles->count())->toBe(1);

    // The live feed eager-loads the trailers currently coupled to each vehicle so the
    // map popover can list them without a second request per marker.
    $vehicle = $vehicles->collection->first()->resource;
    expect($vehicle->relationLoaded('currentTrailers'))->toBeTrue()
        ->and($vehicle->relationLoaded('devices'))->toBeTrue()
        ->and($vehicle->currentTrailers->pluck('uuid')->all())->toBe(['trailer-1']);
    expect((new LiveController())->vehicles(Request::create('/x', 'GET', ['bounds' => [0, 0, 1, 1]]))->count())->toBe(0);
});

test('places lists located places for the company', function () {
    $connection = fleetopsLiveEndpointsBoot();
    $connection->table('places')->insert([
        ['uuid' => 'place-1', 'company_uuid' => 'company-1', 'name' => 'Depot', 'location' => 'POINT(1 1)'],
        ['uuid' => 'place-2', 'company_uuid' => 'company-1', 'name' => 'Unlocated', 'location' => null],
    ]);

    $request = Request::create('/x', 'GET');
    $request->setLaravelSession(app('session.store'));

    $places = (new LiveController())->places($request);
    expect($places->count())->toBe(1);
});

/*
 * Live map panel: the order lists and the fleets' driver jobs. Query counts are asserted not to grow
 * with the number of rows (an N+1 put 524 queries behind 60 active orders), and the driver jobs to be
 * only unfinished ones, capped per driver and sent as compact rows.
 */

// Columns and tables the order cards and the fleet list read, beyond the base fixture
function fleetopsLiveEndpointsExtendForPanel(SQLiteConnection $connection): void
{
    $schema = $connection->getSchemaBuilder();
    $schema->table('orders', function ($blueprint) {
        foreach (['vehicle_assigned_uuid', 'transaction_uuid', 'customer_uuid', 'customer_type', 'facilitator_uuid', 'facilitator_type', 'order_config_uuid'] as $column) {
            $blueprint->string($column)->nullable();
        }
    });

    $schema->table('files', function ($blueprint) {
        foreach (['subject_uuid', 'subject_type', 'original_filename', 'content_type'] as $column) {
            $blueprint->string($column)->nullable();
        }
    });

    $tables = [
        'transactions'   => ['uuid', 'public_id', 'company_uuid', 'amount', 'currency'],
        'fleets'         => ['uuid', 'public_id', 'company_uuid', 'name', 'status', 'service_area_uuid', 'zone_uuid', 'parent_fleet_uuid', 'vendor_uuid', 'task'],
        'fleet_drivers'  => ['uuid', 'fleet_uuid', 'driver_uuid'],
        'fleet_vehicles' => ['uuid', 'fleet_uuid', 'vehicle_uuid'],
        // read by the full Driver resource (custom fields)
        'custom_field_values' => ['uuid', 'company_uuid', 'custom_field_uuid', 'subject_uuid', 'subject_type', 'value', 'value_type'],
        'custom_fields'       => ['uuid', 'company_uuid', 'category_uuid', 'subject_uuid', 'subject_type', 'name', 'label', 'type', 'for'],
        // read when the fleet resource loads full driver jobs itself
        'comments'            => ['uuid', 'public_id', 'company_uuid', 'subject_uuid', 'subject_type', 'parent_comment_uuid', 'author_uuid', 'content'],
        'order_configs'       => ['uuid', 'public_id', 'company_uuid', 'key', 'name', 'namespace'],
    ];
    foreach ($tables as $table => $columns) {
        $schema->create($table, function ($blueprint) use ($columns) {
            $blueprint->increments('id');
            foreach ($columns as $column) {
                $blueprint->string($column)->nullable();
            }
            $blueprint->timestamps();
            $blueprint->timestamp('deleted_at')->nullable();
        });
    }

    $connection->table('places')->insert([
        ['uuid' => 'place-p', 'company_uuid' => 'company-1', 'name' => 'Pickup', 'location' => fleetopsLiveEndpointsWkb(1.30, 103.80)],
        ['uuid' => 'place-d', 'company_uuid' => 'company-1', 'name' => 'Dropoff', 'location' => fleetopsLiveEndpointsWkb(1.35, 103.85)],
    ]);
}

// A driver with its user; each fleet driver gets its own
function fleetopsLiveEndpointsSeedDriver(SQLiteConnection $connection, string $driver, ?string $fleet = null): void
{
    $connection->table('users')->insert(['uuid' => "user-{$driver}", 'company_uuid' => 'company-1', 'name' => "Driver {$driver}"]);
    $connection->table('drivers')->insert(['uuid' => $driver, 'public_id' => "driver_{$driver}", 'company_uuid' => 'company-1', 'user_uuid' => "user-{$driver}", 'online' => '1']);
    if ($fleet) {
        $connection->table('fleet_drivers')->insert(['uuid' => "fd-{$fleet}-{$driver}", 'fleet_uuid' => $fleet, 'driver_uuid' => $driver]);
    }
}

// Orders with a payload, tracking number and status each, one minute apart (newest last)
function fleetopsLiveEndpointsSeedOrders(SQLiteConnection $connection, ?string $driver, int $count, string $status = 'dispatched', string $prefix = 'o'): void
{
    static $minute = 0;
    for ($i = 0; $i < $count; $i++) {
        $key     = "{$prefix}-" . ($driver ?? 'none') . "-{$i}";
        $created = date('Y-m-d H:i:s', strtotime('2026-11-01 00:00:00') + 60 * $minute++);
        $connection->table('payloads')->insert(['uuid' => "payload-{$key}", 'company_uuid' => 'company-1', 'pickup_uuid' => 'place-p', 'dropoff_uuid' => 'place-d']);
        $connection->table('tracking_numbers')->insert(['uuid' => "tn-{$key}", 'company_uuid' => 'company-1', 'tracking_number' => "TRK-{$key}", 'owner_uuid' => "order-{$key}"]);
        $connection->table('tracking_statuses')->insert(['uuid' => "ts-{$key}", 'company_uuid' => 'company-1', 'code' => 'CREATED', 'tracking_number_uuid' => "tn-{$key}"]);
        $connection->table('orders')->insert([
            'uuid'                 => "order-{$key}",
            'public_id'            => "order_{$key}",
            'company_uuid'         => 'company-1',
            'payload_uuid'         => "payload-{$key}",
            'tracking_number_uuid' => "tn-{$key}",
            'driver_assigned_uuid' => $driver,
            'status'               => $status,
            'created_at'           => $created,
            'updated_at'           => $created,
        ]);
    }
}

function fleetopsLiveEndpointsQueryCount(SQLiteConnection $connection, Closure $callback): int
{
    $connection->flushQueryLog();
    $connection->enableQueryLog();
    $callback();
    $count = count($connection->getQueryLog());
    $connection->disableQueryLog();

    return $count;
}

function fleetopsLiveEndpointsInternalRequest(array $query = []): Request
{
    $request = Request::create('/int/v1/fleets', 'GET', $query);
    $request->setLaravelSession(app('session.store'));
    app()->instance('request', $request);

    return $request;
}

test('live orders load the cards of all rows in a fixed number of queries', function () {
    $queriesFor = function (int $driversWithOrders) {
        $connection = fleetopsLiveEndpointsBoot();
        fleetopsLiveEndpointsExtendForPanel($connection);
        for ($d = 1; $d <= $driversWithOrders; $d++) {
            fleetopsLiveEndpointsSeedDriver($connection, "d{$d}");
            fleetopsLiveEndpointsSeedOrders($connection, "d{$d}", 2, 'enroute');
        }
        fleetopsLiveEndpointsSeedOrders($connection, null, $driversWithOrders, 'created');

        $request = fleetopsLiveEndpointsInternalRequest(['active' => '1']);
        $rows    = null;
        $queries = fleetopsLiveEndpointsQueryCount($connection, function () use ($request, &$rows) {
            $rows = (new LiveController())->orders($request)->resolve($request);
        });

        return [$queries, $rows];
    };

    [$fewQueries, $few]   = $queriesFor(2);
    [$manyQueries, $many] = $queriesFor(12);

    // 4 vs 24 rows, each with its own driver and user: same number of queries
    expect($few)->toHaveCount(4)
        ->and($many)->toHaveCount(24)
        ->and($manyQueries)->toBe($fewQueries)
        ->and($manyQueries)->toBeLessThanOrEqual(25);

    // Card shape: compact rows with the driver, payload places and tracking number embedded
    $row = $many[0];
    expect($row['meta']['_index_resource'])->toBeTrue()
        ->and($row['driver_assigned']['name'])->toStartWith('Driver d')
        ->and($row['payload']['pickup']['name'])->toBe('Pickup')
        ->and($row['payload']['dropoff']['name'])->toBe('Dropoff')
        ->and($row['tracking_number'])->not->toBeNull()
        ->and($row)->not->toHaveKeys(['order_config', 'qr_code', 'barcode']);
});

test('fleet panel loads each driver\'s newest unfinished jobs, capped, as compact rows in a fixed number of queries', function () {
    $cap = FleetController::PANEL_JOBS_PER_DRIVER;

    $load = function (int $busyDriverJobs) {
        $connection = fleetopsLiveEndpointsBoot();
        fleetopsLiveEndpointsExtendForPanel($connection);
        $connection->table('fleets')->insert(['uuid' => 'fleet-1', 'public_id' => 'fleet_1', 'company_uuid' => 'company-1', 'name' => 'Fleet One']);
        fleetopsLiveEndpointsSeedDriver($connection, 'busy', 'fleet-1');
        fleetopsLiveEndpointsSeedDriver($connection, 'quiet', 'fleet-1');
        fleetopsLiveEndpointsSeedOrders($connection, 'busy', 3, 'completed', 'done');
        fleetopsLiveEndpointsSeedOrders($connection, 'busy', 2, 'canceled', 'cancel');
        fleetopsLiveEndpointsSeedOrders($connection, 'busy', $busyDriverJobs, 'dispatched');
        fleetopsLiveEndpointsSeedOrders($connection, 'quiet', 2, 'failed');

        $request = fleetopsLiveEndpointsInternalRequest(['with' => ['drivers.jobs']]);
        $fleets  = null;
        $queries = fleetopsLiveEndpointsQueryCount($connection, function () use ($request, &$fleets) {
            $query = Fleet::where('company_uuid', 'company-1');
            FleetController::onQueryRecord($query, $request);
            $fleets = $query->get();
        });

        $drivers = $fleets->first()->drivers->keyBy('uuid');

        return [$queries, $drivers, $request];
    };

    [$fewQueries, $few]                    = $load(4);
    [$manyQueries, $many, $request]        = $load($cap + 15);

    // Only unfinished jobs, newest first; never more than the cap per driver
    $busy = $many['busy']->jobs;
    expect($few['busy']->jobs)->toHaveCount(4)
        ->and($busy)->toHaveCount($cap)
        ->and($busy->pluck('status')->unique()->values()->all())->toBe(['dispatched'])
        ->and($busy->first()->public_id)->toBe('order_o-busy-' . ($cap + 14))
        ->and($busy->map(fn ($job) => (string) $job->created_at)->all())->toBe($busy->sortByDesc('created_at')->map(fn ($job) => (string) $job->created_at)->values()->all())
        ->and($many['quiet']->jobs)->toHaveCount(2)
        ->and($manyQueries)->toBe($fewQueries);

    // The jobs are sent as the live map's compact order card, with their driver embedded
    expect($request->attributes->get(DriverResource::COMPACT_JOBS))->toBeTrue();
    $jobs = (new DriverResource($many['busy']))->getJobs();
    $row  = $jobs->resolve($request)[0];
    expect($jobs->collects)->toBe(OrderIndexResource::class)
        ->and($row['meta']['_index_resource'])->toBeTrue()
        ->and($row['driver_assigned']['name'])->toBe('Driver busy')
        ->and($row['payload']['pickup']['name'])->toBe('Pickup')
        ->and($row)->not->toHaveKeys(['order_config', 'qr_code', 'barcode']);
});

test('live orders page through every row with the total of the same query', function () {
    $connection = fleetopsLiveEndpointsBoot();
    fleetopsLiveEndpointsExtendForPanel($connection);
    fleetopsLiveEndpointsSeedDriver($connection, 'd1');
    fleetopsLiveEndpointsSeedOrders($connection, 'd1', 7, 'enroute');
    fleetopsLiveEndpointsSeedOrders($connection, 'd1', 2, 'completed', 'done');

    $page = function (int $page, int $limit = 3) {
        $request = fleetopsLiveEndpointsInternalRequest(['active' => '1', 'page' => (string) $page, 'limit' => (string) $limit]);

        return (new LiveController())->orders($request)->getData(true);
    };

    $first = $page(1);
    $last  = $page(3);
    expect($first['meta'])->toBe(['total' => 7, 'page' => 1, 'limit' => 3, 'last_page' => 3])
        ->and($first['orders'])->toHaveCount(3)
        ->and($last['orders'])->toHaveCount(1)
        ->and($first['orders'][0]['meta']['_index_resource'])->toBeTrue();

    // Newest first, and the pages together hold every order exactly once
    $ids = array_merge(...array_map(fn ($p) => array_column($page($p)['orders'], 'id'), [1, 2, 3]));
    expect($ids)->toHaveCount(7)
        ->and(array_unique($ids))->toHaveCount(7)
        ->and($ids[0])->toBe('order_o-d1-6');

    // The page size is bounded; without `page` the original unpaged list (up to 60) is returned
    expect($page(1, 1000)['meta']['limit'])->toBe(LiveController::LIVE_ORDERS_MAX_PAGE_SIZE)
        ->and((new LiveController())->orders(fleetopsLiveEndpointsInternalRequest(['active' => '1']))->count())->toBe(7);
});

test('live orders list one driver\'s unfinished jobs by uuid or public id, and nothing for another company\'s driver', function () {
    $connection = fleetopsLiveEndpointsBoot();
    fleetopsLiveEndpointsExtendForPanel($connection);
    fleetopsLiveEndpointsSeedDriver($connection, 'd1');
    fleetopsLiveEndpointsSeedDriver($connection, 'd2');
    fleetopsLiveEndpointsSeedOrders($connection, 'd1', 3, 'dispatched');
    fleetopsLiveEndpointsSeedOrders($connection, 'd1', 1, 'completed', 'done');
    fleetopsLiveEndpointsSeedOrders($connection, 'd2', 2, 'failed');
    $connection->table('drivers')->insert(['uuid' => 'foreign', 'public_id' => 'driver_foreign', 'company_uuid' => 'company-2']);

    $list = fn (?string $driver) => (new LiveController())->orders(fleetopsLiveEndpointsInternalRequest(array_filter(['driver' => $driver, 'page' => '1'])))->getData(true);

    expect($list('d1')['meta']['total'])->toBe(3)
        ->and($list('driver_d1')['meta']['total'])->toBe(3)
        ->and(array_unique(array_column(array_column($list('d2')['orders'], 'driver_assigned'), 'name')))->toBe(['Driver d2'])
        ->and($list('foreign')['meta']['total'])->toBe(0)
        ->and($list('driver_nobody')['meta']['total'])->toBe(0)
        ->and($list(null)['meta']['total'])->toBe(5);
});

test('live order counts agree with the paged lists and count each driver\'s unfinished jobs', function () {
    $connection = fleetopsLiveEndpointsBoot();
    fleetopsLiveEndpointsExtendForPanel($connection);
    fleetopsLiveEndpointsSeedDriver($connection, 'd1');
    fleetopsLiveEndpointsSeedDriver($connection, 'd2');
    fleetopsLiveEndpointsSeedOrders($connection, 'd1', 4, 'enroute');
    fleetopsLiveEndpointsSeedOrders($connection, 'd1', 1, 'created', 'new');
    fleetopsLiveEndpointsSeedOrders($connection, 'd2', 2, 'failed');
    fleetopsLiveEndpointsSeedOrders($connection, 'd2', 3, 'completed', 'done');
    fleetopsLiveEndpointsSeedOrders($connection, null, 5, 'created');

    $counts = (new LiveController())->orderCounts()->getData(true);
    $total  = fn (array $query) => (new LiveController())->orders(fleetopsLiveEndpointsInternalRequest($query + ['page' => '1']))->getData(true)['meta']['total'];

    // Active excludes created and the driverless; each driver counts every unfinished job
    expect($counts)->toBe(['active' => 6, 'unassigned' => 5, 'drivers' => ['d1' => 5, 'd2' => 2]])
        ->and($counts['active'])->toBe($total(['active' => '1']))
        ->and($counts['unassigned'])->toBe($total(['unassigned' => '1']))
        ->and($counts['drivers']['d1'])->toBe($total(['driver' => 'd1']))
        ->and($counts['drivers']['d2'])->toBe($total(['driver' => 'd2']));
});

test('fleet panel in count mode sends no job lists and the drivers\' current jobs as compact rows', function () {
    $connection = fleetopsLiveEndpointsBoot();
    fleetopsLiveEndpointsExtendForPanel($connection);
    $connection->table('fleets')->insert(['uuid' => 'fleet-1', 'public_id' => 'fleet_1', 'company_uuid' => 'company-1', 'name' => 'Fleet One']);
    fleetopsLiveEndpointsSeedDriver($connection, 'busy', 'fleet-1');
    fleetopsLiveEndpointsSeedDriver($connection, 'quiet', 'fleet-1');
    fleetopsLiveEndpointsSeedOrders($connection, 'busy', 40, 'dispatched');
    $connection->table('drivers')->where('uuid', 'busy')->update(['current_job_uuid' => 'order-o-busy-39']);

    $request = fleetopsLiveEndpointsInternalRequest(['with' => ['drivers.currentJob'], 'driver_jobs' => 'count']);
    $fleets  = null;
    $queries = fleetopsLiveEndpointsQueryCount($connection, function () use ($request, &$fleets) {
        $query = Fleet::where('company_uuid', 'company-1')->with('drivers');
        FleetController::onQueryRecord($query, $request);
        $fleets = $query->get();
    });

    $drivers = $fleets->first()->drivers->keyBy('uuid');
    expect($request->attributes->get(FleetController::DRIVER_JOBS_COUNT_ONLY))->toBeTrue()
        ->and($drivers['busy']->relationLoaded('jobs'))->toBeFalse()
        ->and($drivers['busy']->currentJob->public_id)->toBe('order_o-busy-39')
        ->and($queries)->toBeLessThanOrEqual(20);

    // The fleet resource does not load the jobs itself either; it does for other lists that want jobs
    $loadedDrivers = function (bool $countOnly) use ($fleets) {
        $fleet = $fleets->first()->replicate()->setRelation('drivers', $fleets->first()->drivers->map(fn ($driver) => (clone $driver)->unsetRelation('jobs')));
        $wants = Request::create('/x', 'GET', ['with' => ['jobs' => '1']]);
        if ($countOnly) {
            $wants->attributes->set(FleetController::DRIVER_JOBS_COUNT_ONLY, true);
        }

        return (new ReflectionMethod(Fleetbase\FleetOps\Http\Resources\v1\Fleet::class, 'loadedDrivers'))->invoke(new Fleetbase\FleetOps\Http\Resources\v1\Fleet($fleet), $wants);
    };
    expect($loadedDrivers(true)->first()->relationLoaded('jobs'))->toBeFalse()
        ->and($loadedDrivers(false)->first()->relationLoaded('jobs'))->toBeTrue();

    // The current job is a compact order card
    $current = json_decode(json_encode((new DriverResource($drivers['busy']))->toArray($request)['current_job']), true);
    expect($current['meta']['_index_resource'])->toBeTrue()
        ->and($current['payload']['pickup']['name'])->toBe('Pickup')
        ->and($current)->not->toHaveKeys(['order_config', 'qr_code', 'barcode']);
});

test('driver jobs stay full orders unless the fleet panel asked for compact ones', function () {
    $connection = fleetopsLiveEndpointsBoot();
    fleetopsLiveEndpointsExtendForPanel($connection);
    fleetopsLiveEndpointsSeedDriver($connection, 'd1');
    fleetopsLiveEndpointsSeedOrders($connection, 'd1', 1, 'dispatched');
    fleetopsLiveEndpointsInternalRequest();

    $driver = Fleetbase\FleetOps\Models\Driver::with('jobs')->where('uuid', 'd1')->first();

    expect((new DriverResource($driver))->getJobs()->collects)->toBe(Fleetbase\FleetOps\Http\Resources\v1\Order::class);
});

test('list rows serialize a shared driver and place once per request', function () {
    $connection = fleetopsLiveEndpointsBoot();
    fleetopsLiveEndpointsExtendForPanel($connection);
    fleetopsLiveEndpointsSeedDriver($connection, 'd1');
    fleetopsLiveEndpointsSeedOrders($connection, 'd1', 3, 'enroute');

    $orders = Fleetbase\FleetOps\Models\Order::with(['driverAssigned', 'payload.pickup', 'payload.dropoff', 'trackingNumber', 'trackingStatuses'])->get();
    expect($orders->pluck('driverAssigned')->unique(fn ($driver) => spl_object_id($driver)))->toHaveCount(1);

    // Rows hold the same driver resource, still unresolved (nested resources resolve while encoding)
    $request = fleetopsLiveEndpointsInternalRequest();
    $shallow = OrderIndexResource::collection($orders)->resolve($request);
    expect($shallow[0]['driver_assigned'])->toBeInstanceOf(Fleetbase\FleetOps\Http\Resources\v1\Index\Driver::class)
        ->and($shallow[0]['driver_assigned'])->toBe($shallow[2]['driver_assigned']);

    // Encoded as the response is: one shared resource per model (the driver, the pickup and the
    // dropoff place), each computing its output once
    $rows   = json_decode(json_encode($shallow), true);
    $shared = $request->attributes->get(OrderIndexResource::SHARED_RESOURCES);
    expect($shared)->toBeInstanceOf(WeakMap::class)
        ->and(count($shared))->toBe(3)
        ->and(array_column(array_column($rows, 'driver_assigned'), 'name'))->toBe(['Driver d1', 'Driver d1', 'Driver d1'])
        ->and($rows[0]['payload']['dropoff'])->toBe($rows[2]['payload']['dropoff']);

    // The shared resource keeps its first output instead of computing it again
    $driverResource = $shallow[0]['driver_assigned'];
    $orders->first()->driverAssigned->setRelation('user', null);
    expect($driverResource->resolve($request)['name'])->toBe('Driver d1');

    // A new request starts empty: nothing is reused across requests
    $next  = fleetopsLiveEndpointsInternalRequest();
    $again =OrderIndexResource::collection($orders->take(1))->resolve($next);
    expect($again[0]['driver_assigned'])->not->toBe($driverResource)
        ->and(count($next->attributes->get(OrderIndexResource::SHARED_RESOURCES)))->toBe(1);
});

test('place country data is read once per country code for the process', function () {
    $memo = new ReflectionProperty(Place::class, 'countryDataByCode');
    $memo->setValue(null, []);

    // The shared cache holding the country records; counts the reads
    $redis = new class {
        public int $reads = 0;

        public function connection(): self
        {
            return $this;
        }

        public function exists(string $key): bool
        {
            return $key === 'countryData:ZZ';
        }

        public function get(string $key): string
        {
            $this->reads++;

            return '{"name":{"common":"Testland"}}';
        }

        public function __call(string $method, array $arguments): mixed
        {
            return null;
        }
    };
    app()->instance('redis', $redis);
    Illuminate\Support\Facades\Redis::clearResolvedInstance('redis');

    // Many places and accessor reads, one cache read; a code with no record gives no data
    foreach (range(1, 5) as $i) {
        expect((new Place(['country' => 'ZZ']))->country_name)->toBe('Testland');
    }
    expect($redis->reads)->toBe(1)
        ->and((new Place(['country' => 'QQ']))->country_data)->toBe([])
        ->and((new Place(['country' => null]))->country_data)->toBe([]);

    $memo->setValue(null, []);
    Illuminate\Support\Facades\Redis::clearResolvedInstance('redis');
});
