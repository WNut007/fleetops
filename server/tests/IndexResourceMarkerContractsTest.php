<?php

use Fleetbase\Casts\Json;
use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Models\Place;
use Fleetbase\FleetOps\Models\Vehicle;
use Fleetbase\FleetOps\Traits\StripsIndexResourceMarker;
use Illuminate\Database\ConnectionResolver;
use Illuminate\Database\Eloquent\Model as EloquentModel;
use Illuminate\Database\SQLiteConnection;
use Illuminate\Events\Dispatcher;

class IndexResourceMarkerProbe extends EloquentModel
{
    use StripsIndexResourceMarker;

    protected $table   = 'index_marker_probes';
    protected $guarded = [];
    public $timestamps = false;
    protected $casts   = ['meta' => Json::class];
}

function indexMarkerProbeConnection(): SQLiteConnection
{
    $pdo        = new PDO('sqlite::memory:');
    $connection = new SQLiteConnection($pdo);
    $connection->getSchemaBuilder()->create('index_marker_probes', function ($table) {
        $table->increments('id');
        $table->text('meta')->nullable();
    });
    $resolver = new ConnectionResolver(['default' => $connection]);
    $resolver->setDefaultConnection('default');
    EloquentModel::setConnectionResolver($resolver);
    EloquentModel::setEventDispatcher(new Dispatcher());
    EloquentModel::clearBootedModels();

    return $connection;
}

test('driver, vehicle, place and order strip the index-resource marker before they are saved', function () {
    foreach ([Driver::class, Vehicle::class, Place::class, Order::class] as $class) {
        expect(class_uses_recursive($class))->toHaveKey(StripsIndexResourceMarker::class);
    }
});

test('a marker a client sends in meta is never stored, on create or update; other meta stays', function () {
    $connection = indexMarkerProbeConnection();
    $stored     = fn ($id) => json_decode($connection->table('index_marker_probes')->where('id', $id)->value('meta'), true);

    $probe = IndexResourceMarkerProbe::create(['meta' => ['_index_resource' => true, 'note' => 'keep me']]);
    expect($stored($probe->id))->toBe(['note' => 'keep me']);

    $probe->update(['meta' => ['_index_resource' => true, 'note' => 'changed', 'speed_label' => '10 km/h']]);
    expect($stored($probe->id))->toBe(['note' => 'changed', 'speed_label' => '10 km/h']);

    $probe->update(['meta' => ['_index_resource' => true]]);
    expect($stored($probe->id))->toBe([]);

    $plain = IndexResourceMarkerProbe::create(['meta' => ['note' => 'untouched']]);
    expect($stored($plain->id))->toBe(['note' => 'untouched']);

    $empty = IndexResourceMarkerProbe::create(['meta' => null]);
    expect($connection->table('index_marker_probes')->where('id', $empty->id)->value('meta'))->toBe('null');
});

test('the marker is removed from array, object and JSON meta values', function () {
    $strip = fn ($meta) => IndexResourceMarkerProbe::withoutIndexResourceMarker($meta);

    expect($strip(['_index_resource' => true, 'a' => 1]))->toBe(['a' => 1]);
    expect($strip(['a' => 1]))->toBe(['a' => 1]);
    expect($strip('{"_index_resource":true,"a":1}'))->toBe(['a' => 1]);
    expect($strip('{"a":1}'))->toBe('{"a":1}');
    expect($strip('not json'))->toBe('not json');
    expect($strip(null))->toBeNull();

    $object = (object) ['_index_resource' => true, 'a' => 1];
    expect((array) $strip($object))->toBe(['a' => 1]);
    expect(property_exists($object, '_index_resource'))->toBeTrue();
});
