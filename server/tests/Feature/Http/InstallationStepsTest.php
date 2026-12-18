<?php

use Fleetbase\FleetOps\Http\Controllers\DriverApp\v1\DriverAppController;
use Fleetbase\FleetOps\Http\Middleware\AuthenticateDriverApp;
use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\InstallationJob;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Support\Installations;
use Fleetbase\FleetOps\Support\OrderConfig\OrderConfigTemplates;
use Illuminate\Database\ConnectionResolver;
use Illuminate\Database\Eloquent\Model as EloquentModel;
use Illuminate\Database\SQLiteConnection;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;

/**
 * Installation service at an order stop, driven through the driver app API as the phone does: the
 * steps refused without their photos, crew or signature, a stop without a job, another driver's
 * job, and the photo proof call without a stage.
 */
if (!function_exists('Fleetbase\Support\session')) {
    eval('namespace Fleetbase\Support; function session($key = null, $default = null) { if ($key === null) { return new class { public function has($k) { return \session($k) !== null; } public function get($k, $d = null) { return \session($k, $d); } }; } return \session($key, $default); }');
}

if (!function_exists('Fleetbase\Support\auth')) {
    eval('namespace Fleetbase\Support; function auth() { return new class { public function user() { return null; } public function id() { return null; } }; }');
}

if (!function_exists('Fleetbase\FleetOps\Http\Controllers\Api\v1\event')) {
    eval('namespace Fleetbase\FleetOps\Http\Controllers\Api\v1; function event($event = null) { if (\FleetOpsInstallationRecorder::$throwOnEvent) { throw new \RuntimeException(\'event listener blew up\'); } \FleetOpsInstallationRecorder::$events[] = $event; return $event; }');
}

if (!function_exists('Fleetbase\FleetOps\Support\event')) {
    eval('namespace Fleetbase\FleetOps\Support; function event($event = null) { \FleetOpsInstallationRecorder::$events[] = $event; return $event; }');
}

if (!function_exists('Fleetbase\Observers\event')) {
    eval('namespace Fleetbase\Observers; function event($event = null, $payload = []) { return []; }');
}

if (!function_exists('Fleetbase\FleetOps\Models\dispatch')) {
    eval('namespace Fleetbase\FleetOps\Models; function dispatch($job = null) { $GLOBALS["fleetopsInstallationDispatches"][] = $job; return new class { public function afterCommit() { return $this; } public function __call($m, $a) { return $this; } }; }');
}

if (!function_exists('Fleetbase\FleetOps\Models\event')) {
    eval('namespace Fleetbase\FleetOps\Models; function event($event = null) { \FleetOpsInstallationRecorder::$events[] = $event; return $event; }');
}

if (!Request::hasMacro('or')) {
    Request::macro('or', function (array $params = [], $default = null) {
        foreach ($params as $param) {
            if ($this->has($param)) {
                return $this->input($param);
            }
        }

        return $default;
    });
}

if (!Request::hasMacro('isString')) {
    Request::macro('isString', function ($key) {
        return is_string($this->input($key));
    });
}

if (!Request::hasMacro('isArray')) {
    Request::macro('isArray', function ($key) {
        return is_array($this->input($key));
    });
}

class FleetOpsInstallationRecorder
{
    public static array $events = [];

    /** When set, the event() shim throws so failure branches can be reached. */
    public static bool $throwOnEvent = false;
}

function fleetopsInstallationBoot(): SQLiteConnection
{
    if (!Str::hasMacro('humanize')) {
        Str::macro('humanize', fn ($value, $uppercase = true) => str_replace('_', ' ', Str::snake((string) $value)));
    }

    $pdo = new PDO('sqlite::memory:');
    $pdo->sqliteCreateFunction('ST_PointFromText', fn ($wkt, $srid = 0, $axisOrder = null) => $wkt);
    $pdo->sqliteCreateFunction('ST_GeomFromText', fn ($wkt, $srid = 0, $axisOrder = null) => $wkt);
    $connection = new SQLiteConnection($pdo);
    $resolver   = new ConnectionResolver(['default' => $connection, 'mysql' => $connection]);
    $resolver->setDefaultConnection('mysql');
    EloquentModel::setConnectionResolver($resolver);
    if (!EloquentModel::getEventDispatcher()) {
        EloquentModel::setEventDispatcher(new Illuminate\Events\Dispatcher());
    }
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

    app()->instance('fleetops.geocoder', new class {
        public function geocodeQuery($query)
        {
            return $this;
        }

        public function reverseQuery($query)
        {
            return $this;
        }

        public function all()
        {
            return [];
        }

        public function __call($method, $arguments)
        {
            return $this;
        }
    });
    app()->instance('responsecache', new class {
        public function __call($method, $arguments)
        {
            return null;
        }
    });
    config()->set('activitylog.enabled', false);
    config()->set('activitylog.default_auth_driver', 'web');
    app()->bind(Illuminate\Contracts\Config\Repository::class, fn () => config());

    $barcodeFake = new class {
        public function __call($method, $arguments)
        {
            return 'barcode';
        }
    };
    app()->instance('DNS2D', $barcodeFake);
    app()->instance('DNS1D', $barcodeFake);

    $schema = $connection->getSchemaBuilder();
    app()->instance('db.schema', $schema);
    $tables = [
        'orders'              => ['uuid', 'public_id', 'internal_id', 'adhoc_strategy', 'required_vehicle_type', 'company_uuid', 'payload_uuid', 'order_config_uuid', 'tracking_number_uuid', 'driver_assigned_uuid', 'status', 'type', 'adhoc', 'dispatched', 'dispatched_at', 'started', 'started_at', 'scheduled_at', 'meta', 'distance', 'time', 'pod_required', 'pod_method', 'orchestrator_priority', 'adhoc_distance', 'notes', 'customer_uuid', 'customer_type', 'facilitator_uuid', 'facilitator_type', 'vehicle_assigned_uuid', 'route_uuid', 'purchase_rate_uuid', 'transaction_uuid', 'time_window_start', 'time_window_end', 'required_skills', '_key'],
        'payloads'            => ['uuid', 'public_id', 'company_uuid', 'pickup_uuid', 'dropoff_uuid', 'return_uuid', 'current_waypoint_uuid', 'pickup_tracking_number_uuid', 'dropoff_tracking_number_uuid', 'meta', 'type', 'payment_method', 'cod_amount', 'cod_currency', '_key'],
        'places'              => ['uuid', 'public_id', 'company_uuid', 'name', 'street1', 'city', 'country', 'location', 'meta', 'street2', 'province', 'postal_code', 'phone', 'type', 'owner_uuid', 'owner_type', '_key', '_import_id'],
        'waypoints'           => ['uuid', 'public_id', 'company_uuid', 'payload_uuid', 'place_uuid', 'tracking_number_uuid', 'customer_uuid', 'customer_type', 'order', 'type', '_key', '_import_id'],
        'drivers'             => ['uuid', 'public_id', 'company_uuid', 'user_uuid', 'vehicle_uuid', 'status', 'online', 'location', 'current_job_uuid'],
        'users'               => ['uuid', 'public_id', 'company_uuid', 'name', 'status', 'type', 'email', 'phone', 'password', 'slug', 'username', 'meta', '_key'],
        'order_configs'       => ['uuid', 'public_id', 'company_uuid', 'policies', 'triggers', 'name', 'key', 'namespace', 'description', 'flow', 'entities', 'meta', 'version', 'core_service', 'status', 'type', '_key'],
        'tracking_numbers'    => ['uuid', 'public_id', 'company_uuid', 'tracking_number', 'region', 'location', 'status_uuid', 'owner_uuid', 'owner_type', 'qr_code', 'barcode', '_key'],
        'tracking_statuses'   => ['uuid', 'public_id', 'company_uuid', 'tracking_number_uuid', 'proof_uuid', 'status', 'details', 'location', 'code', 'complete', '_key'],
        'entities'            => ['uuid', 'public_id', 'company_uuid', 'payload_uuid', 'destination_uuid', 'tracking_number_uuid', 'customer_uuid', 'customer_type', 'name', 'type', 'meta', 'internal_id', 'qr_code', 'barcode', 'photo_uuid', '_key', '_import_id'],
        'proofs'              => ['uuid', 'public_id', 'company_uuid', 'order_uuid', 'file_uuid', 'subject_uuid', 'subject_type', 'remarks', 'raw_data', 'data', '_key'],
        'files'               => ['uuid', 'public_id', 'company_uuid', 'type', 'path', 'disk', 'name', 'bucket'],
        'settings'            => ['key', 'value'],
        'installation_jobs'   => ['uuid', 'public_id', 'company_uuid', 'order_uuid', 'waypoint_uuid', 'contractor_vendor_uuid', 'job_type', 'items', 'scheduled_at', 'status', 'started_at', 'finished_at', 'failed_reason_code', 'failed_note', 'accepted_by_name', 'accepted_signature_proof_uuid', 'notes'],
        'installation_crew'   => ['uuid', 'installation_job_uuid', 'name', 'role', 'vendor_uuid', 'driver_uuid', 'present'],
        'companies'           => ['uuid', 'public_id', 'name', 'country'],
        'positions'           => ['uuid', 'public_id', 'company_uuid', 'subject_uuid', 'subject_type', 'destination_uuid', 'coordinates', 'heading', 'bearing', 'speed', 'altitude', 'order_uuid', '_key'],
        'purchase_rates'      => ['uuid', 'public_id', 'company_uuid', 'customer_uuid', 'customer_type', 'service_quote_uuid', 'payload_uuid', 'order_uuid', 'status', 'amount', 'currency', '_key'],
        'service_quotes'      => ['uuid', 'public_id', 'company_uuid', 'request_id', 'service_rate_uuid', 'payload_uuid', 'amount', 'currency', 'meta', '_key'],
        'service_quote_items' => ['uuid', 'service_quote_uuid', 'amount', 'details', 'code'],
        'vehicles'            => ['uuid', 'public_id', 'company_uuid', 'name', 'plate_number', 'location', 'online'],
        'contacts'            => ['uuid', 'public_id', 'company_uuid', 'name', 'type', 'email', 'phone'],
        'vendors'             => ['uuid', 'public_id', 'company_uuid', 'name', 'email', 'phone'],
        'order_offers'        => ['uuid', 'company_uuid', 'order_uuid', 'driver_uuid', 'status', 'distance', 'expires_at', 'responded_at'],
    ];
    foreach ($tables as $table => $columns) {
        $schema->create($table, function ($blueprint) use ($columns) {
            $blueprint->increments('id');
            foreach ($columns as $column) {
                if (in_array($column, ['core_service', 'started', 'adhoc', 'dispatched'], true)) {
                    $blueprint->integer($column)->nullable();
                    continue;
                }
                $blueprint->string($column)->nullable();
            }
            $blueprint->timestamps();
            $blueprint->timestamp('deleted_at')->nullable();
        });
    }

    config()->set('fleetops.server_text_locale', 'th');
    session(['company' => 'company-1', 'user' => 'user-1']);

    $insert = fn (string $table, array $rows) => $connection->table($table)->insert($rows);
    $flow   = OrderConfigTemplates::attributes('delivery-installation')['flow'];
    $insert('companies', ['uuid' => 'company-1', 'name' => 'Acme', 'country' => 'TH']);
    $insert('order_configs', ['uuid' => 'config-1', 'public_id' => 'order_config_i', 'company_uuid' => 'company-1', 'name' => 'ส่ง + ติดตั้ง', 'key' => 'delivery-installation', 'namespace' => 'system:order-config:delivery-installation', 'status' => 'private', 'version' => '0.0.1', 'flow' => json_encode($flow)]);
    $insert('users', [['uuid' => 'user-1', 'company_uuid' => 'company-1', 'name' => 'Driver One'], ['uuid' => 'user-2', 'company_uuid' => 'company-1', 'name' => 'Driver Two']]);
    $insert('drivers', [['uuid' => 'driver-1', 'public_id' => 'driver_one', 'company_uuid' => 'company-1', 'user_uuid' => 'user-1'], ['uuid' => 'driver-2', 'public_id' => 'driver_two', 'company_uuid' => 'company-1', 'user_uuid' => 'user-2']]);
    foreach (['p', 'a', 'b'] as $key) {
        $insert('places', ['uuid' => "place-$key", 'public_id' => "place_$key", 'company_uuid' => 'company-1', 'name' => "Stop $key"]);
    }
    foreach (['o', 'a', 'b', 'p'] as $key) {
        $insert('tracking_numbers', ['uuid' => "tn-$key", 'company_uuid' => 'company-1', 'tracking_number' => "TRK-$key"]);
    }
    $insert('payloads', ['uuid' => 'payload-1', 'company_uuid' => 'company-1', 'pickup_uuid' => 'place-p', 'pickup_tracking_number_uuid' => 'tn-p']);
    foreach (['a', 'b'] as $order => $key) {
        $insert('waypoints', ['uuid' => "waypoint-$key", 'public_id' => "waypoint_$key", 'company_uuid' => 'company-1', 'payload_uuid' => 'payload-1', 'place_uuid' => "place-$key", 'tracking_number_uuid' => "tn-$key", 'order' => $order, 'type' => 'dropoff']);
    }
    $insert('orders', ['uuid' => 'order-1', 'public_id' => 'order_install', 'company_uuid' => 'company-1', 'payload_uuid' => 'payload-1', 'order_config_uuid' => 'config-1', 'tracking_number_uuid' => 'tn-o', 'driver_assigned_uuid' => 'driver-1', 'status' => 'started', 'type' => 'delivery-installation', 'adhoc' => 0, 'dispatched' => 1, 'started' => 1]);
    fleetopsInstallationStep($connection, 'p', 'picked_up', true);
    $insert('installation_jobs', ['uuid' => 'job-b', 'public_id' => 'installation_b', 'company_uuid' => 'company-1', 'order_uuid' => 'order-1', 'waypoint_uuid' => 'waypoint-b', 'job_type' => 'install', 'status' => 'pending', 'items' => '[]']);
    $insert('installation_crew', ['uuid' => '11111111-1111-4111-8111-111111111111', 'installation_job_uuid' => 'job-b', 'name' => 'ช่างเอ', 'role' => 'lead', 'present' => 0]);

    return $connection;
}

/** Puts a stop at a step, as if it had been taken. */
function fleetopsInstallationStep(SQLiteConnection $connection, string $stop, string $code, bool $complete = false): void
{
    $uuid = (string) Str::uuid();
    $connection->table('tracking_statuses')->insert(['uuid' => $uuid, 'company_uuid' => 'company-1', 'tracking_number_uuid' => "tn-$stop", 'code' => strtoupper($code), 'status' => $code, 'complete' => $complete ? 1 : 0, 'created_at' => now()->toDateTimeString()]);
    $connection->table('tracking_numbers')->where('uuid', "tn-$stop")->update(['status_uuid' => $uuid]);
}

function fleetopsInstallationPhoto(SQLiteConnection $connection, string $stage, string $type = 'photo', array $data = []): string
{
    $uuid = (string) Str::uuid();
    $connection->table('files')->insert(['uuid' => "file-$uuid", 'type' => $type]);
    $connection->table('proofs')->insert(['uuid' => $uuid, 'public_id' => "proof_$uuid", 'company_uuid' => 'company-1', 'order_uuid' => 'order-1', 'subject_uuid' => 'waypoint-b', 'file_uuid' => "file-$uuid", 'data' => json_encode(['stage' => $stage, 'installation_job_uuid' => 'job-b'] + $data), 'created_at' => now()->toDateTimeString()]);

    return "proof_$uuid";
}

function fleetopsInstallationRequest(array $input = [], string $driver = 'driver-1', string $method = 'POST'): Request
{
    $request = Request::create('/driver/v1/orders/order_install', $method, $input);
    $request->attributes->set(AuthenticateDriverApp::DRIVER_ATTRIBUTE, Driver::where('uuid', $driver)->first());

    return $request;
}

function fleetopsInstallationTake(string $code, string $stop, array $input = []): mixed
{
    return (new DriverAppController())->activity(fleetopsInstallationRequest(['code' => $code, 'waypoint' => "place_$stop"] + $input), 'order_install');
}

function fleetopsInstallationCodes(string $stop): array
{
    $next = (new DriverAppController())->next(fleetopsInstallationRequest(['waypoint' => "place_$stop"], 'driver-1', 'GET'), 'order_install');

    return array_column($next->getData(true), 'code');
}

function fleetopsInstallationRefusal(mixed $response): string
{
    expect($response)->toBeInstanceOf(JsonResponse::class)->and($response->getStatusCode())->toBe(422);

    return $response->getData(true)['errors'][0];
}

test('a stop with a job is offered the installation steps and one without is simply delivered', function () {
    $connection = fleetopsInstallationBoot();
    fleetopsInstallationStep($connection, 'a', 'arrived');
    fleetopsInstallationStep($connection, 'b', 'arrived');

    expect(fleetopsInstallationCodes('a'))->toBe(['completed'])
        ->and(fleetopsInstallationCodes('b'))->toBe(['delivered', 'failed']);
});

test('each step is refused in Thai until its photos and crew are there, then moves the job', function () {
    $connection = fleetopsInstallationBoot();
    $job        = fn () => InstallationJob::where('uuid', 'job-b')->first();
    fleetopsInstallationStep($connection, 'b', 'arrived');

    expect(fleetopsInstallationRefusal(fleetopsInstallationTake('delivered', 'b')))->toBe('ต้องถ่ายรูปก่อนติดตั้งอย่างน้อย 1 รูป (มีแล้ว 0 รูป)')
        ->and($job()->status)->toBe('pending');
    fleetopsInstallationPhoto($connection, 'before');
    fleetopsInstallationTake('delivered', 'b');
    expect($job()->status)->toBe('delivered');

    expect(fleetopsInstallationRefusal(fleetopsInstallationTake('installing', 'b')))->toBe('ต้องติ๊กชื่อทีมที่มาวันนี้อย่างน้อย 1 คน');
    $crew = [['uuid' => '11111111-1111-4111-8111-111111111111', 'name' => 'ช่างเอ', 'role' => 'lead', 'present' => true], ['name' => 'ช่างบี', 'role' => 'helper', 'present' => true]];
    (new DriverAppController())->installationCrew(fleetopsInstallationRequest(['crew' => $crew]), 'installation_b');
    expect($job()->crew->pluck('present', 'name')->all())->toBe(['ช่างเอ' => true, 'ช่างบี' => true]);
    fleetopsInstallationTake('installing', 'b');
    expect($job()->status)->toBe('installing')->and($job()->started_at)->not->toBeNull();

    fleetopsInstallationPhoto($connection, 'after');
    expect(fleetopsInstallationRefusal(fleetopsInstallationTake('installed', 'b')))->toBe('ต้องถ่ายรูปหลังติดตั้งอย่างน้อย 2 รูป (มีแล้ว 1 รูป)');
    fleetopsInstallationPhoto($connection, 'after');
    fleetopsInstallationTake('installed', 'b');
    expect($job()->status)->toBe('installed');

    $signature = fleetopsInstallationPhoto($connection, 'none', 'signature');
    $photo     = fleetopsInstallationPhoto($connection, 'after');
    expect(fleetopsInstallationTake('accepted', 'b')->getStatusCode())->toBe(422)
        ->and(fleetopsInstallationRefusal(fleetopsInstallationTake('accepted', 'b', ['proof_id' => $signature])))->toBe('กรุณาพิมพ์ชื่อผู้ตรวจรับ')
        ->and(fleetopsInstallationRefusal(fleetopsInstallationTake('accepted', 'b', ['proof_id' => $photo, 'accepted_by_name' => 'คุณลูกค้า'])))->toBe('ต้องมีลายเซ็นของลูกค้า');
    fleetopsInstallationTake('accepted', 'b', ['proof_id' => $signature, 'accepted_by_name' => 'คุณลูกค้า']);

    expect($job()->status)->toBe('accepted')
        ->and($job()->accepted_by_name)->toBe('คุณลูกค้า')
        ->and($job()->accepted_signature_proof_uuid)->not->toBeNull()
        ->and($job()->finished_at)->not->toBeNull()
        // stop A is still open, so the order itself is not finished
        ->and($connection->table('orders')->value('status'))->toBe('started');
});

test('failing needs a listed reason, a note for "other", and a photo of the problem', function () {
    $connection = fleetopsInstallationBoot();
    fleetopsInstallationStep($connection, 'b', 'installing');

    expect(fleetopsInstallationRefusal(fleetopsInstallationTake('failed', 'b', ['reason_code' => 'customer_absent'])))->toContain('ต้องถ่ายรูปจุดที่มีปัญหา');
    fleetopsInstallationPhoto($connection, 'problem');
    expect(fleetopsInstallationRefusal(fleetopsInstallationTake('failed', 'b', ['reason_code' => 'made_up'])))->toBe('กรุณาเลือกเหตุผลที่ติดตั้งไม่สำเร็จ')
        ->and(fleetopsInstallationRefusal(fleetopsInstallationTake('failed', 'b', ['reason_code' => 'other'])))->toBe('กรุณาระบุรายละเอียดเหตุผล');
    fleetopsInstallationTake('failed', 'b', ['reason_code' => 'other', 'note' => 'ไฟดับทั้งตึก']);

    expect(InstallationJob::first()->only(['status', 'failed_reason_code', 'failed_note']))->toBe(['status' => 'failed', 'failed_reason_code' => 'other', 'failed_note' => 'ไฟดับทั้งตึก']);
});

test('accepting with remarks needs the remark and a photo, and keeps the office notes', function () {
    $connection = fleetopsInstallationBoot();
    $connection->table('installation_jobs')->update(['notes' => 'โทรก่อนถึง']);
    fleetopsInstallationStep($connection, 'b', 'installed');
    fleetopsInstallationPhoto($connection, 'problem');

    expect(fleetopsInstallationRefusal(fleetopsInstallationTake('accepted_with_notes', 'b')))->toBe('กรุณาระบุข้อสังเกตของลูกค้า');
    fleetopsInstallationTake('accepted_with_notes', 'b', ['note' => 'ผนังเป็นรอย']);

    expect(InstallationJob::first()->status)->toBe('accepted_with_notes')
        ->and(InstallationJob::first()->notes)->toBe("โทรก่อนถึง\nผนังเป็นรอย");
});

test('another driver sees neither the order nor its installation job', function () {
    fleetopsInstallationBoot();
    $controller = new DriverAppController();
    $crew       = ['crew' => [['name' => 'x', 'role' => 'lead', 'present' => true]]];

    expect($controller->installationCrew(fleetopsInstallationRequest($crew, 'driver-2'), 'installation_b')->getStatusCode())->toBe(404)
        ->and($controller->activity(fleetopsInstallationRequest(['code' => 'delivered'], 'driver-2'), 'order_install')->getStatusCode())->toBe(404)
        ->and($controller->photo(fleetopsInstallationRequest(['stage' => 'before'], 'driver-2'), 'order_install')->getStatusCode())->toBe(404);
});

test('photos: a known stage at a stop with the job, sent twice counts once; without a stage the old call is untouched', function () {
    $connection = fleetopsInstallationBoot();
    $controller = new DriverAppController();
    $code       = fn ($response) => $response->getData(true)['code'];

    expect($code($controller->photo(fleetopsInstallationRequest(['stage' => 'sideways']), 'order_install', 'place_b')))->toBe('photo_stage_unknown')
        ->and($code($controller->photo(fleetopsInstallationRequest(['stage' => 'after']), 'order_install', 'place_a')))->toBe('photo_job_mismatch')
        ->and($code($controller->photo(fleetopsInstallationRequest(['stage' => 'after', 'installation_job' => 'installation_other']), 'order_install', 'place_b')))->toBe('photo_job_mismatch');

    $stored = fleetopsInstallationPhoto($connection, 'after', 'photo', ['client_id' => 'phone-1']);
    $again  = $controller->photo(fleetopsInstallationRequest(['stage' => 'after', 'client_id' => 'phone-1', 'photos' => ['/9j/']]), 'order_install', 'place_b');
    expect($again->resource->public_id)->toBe($stored)
        ->and(Installations::photoCounts(InstallationJob::first())['after'])->toBe(1);

    // the old call goes to the public API's own validation, as before
    $old = $controller->photo(fleetopsInstallationRequest([]), 'order_install', 'place_b');
    expect($old->getData(true))->toHaveKey('error');
});

test('installations sent with an order are checked and stored against their stop', function () {
    $connection = fleetopsInstallationBoot();
    $connection->table('installation_jobs')->delete();

    expect(Installations::normalizeInput([['stop' => 1, 'job_type' => 'paint']], 'company-1'))->toBe([[], 'job_type'])
        ->and(Installations::normalizeInput([['stop' => 1], ['stop' => '1']], 'company-1'))->toBe([[], 'duplicate'])
        ->and(Installations::normalizeInput([['stop' => 1, 'contractor_vendor_uuid' => 'someone-elses']], 'company-1'))->toBe([[], 'contractor'])
        ->and(Installations::normalizeInput(null, 'company-1'))->toBe([[], null]);

    [$list] = Installations::normalizeInput([['stop' => 1, 'job_type' => 'install', 'crew' => [['name' => ' ช่างซี ', 'role' => 'boss'], ['name' => '']]]], 'company-1');
    Installations::createForOrder(Order::where('uuid', 'order-1')->first(), $list);

    $job = InstallationJob::first();
    expect($job->waypoint_uuid)->toBe('waypoint-b')
        ->and($job->status)->toBe('pending')
        ->and($job->crew->map->only(['name', 'role'])->all())->toBe([['name' => 'ช่างซี', 'role' => 'technician']]);
});
