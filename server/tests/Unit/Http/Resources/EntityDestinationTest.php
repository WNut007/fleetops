<?php

use Fleetbase\FleetOps\Http\Resources\v1\Entity as EntityResource;
use Fleetbase\FleetOps\Models\Entity;
use Fleetbase\FleetOps\Models\Place;
use Illuminate\Http\Request;

/**
 * Mobile request 13: on the driver API each payload item names the stop it goes to — `destination` =
 * the stop's place id (as payload.waypoints[].id), null for an item of the whole order — next to its
 * details. The console (internal API) keeps destination_uuid and gets no `destination`.
 */
class FleetOpsEntityDestinationRoute
{
    public array $action = ['namespace' => 'Fleetbase\FleetOps\Http\Controllers\DriverApp\v1'];

    public function __construct(private string $uri, string $namespace = '')
    {
        if ($namespace !== '') {
            $this->action = ['namespace' => $namespace];
        }
    }

    public function uri(): string
    {
        return $this->uri;
    }
}

class FleetOpsEntityDestinationPlaceFake extends Place
{
    public function getAttribute($key)
    {
        return $this->attributes[$key] ?? null;
    }
}

class FleetOpsEntityDestinationFake extends Entity
{
    public function getAttribute($key)
    {
        if ($this->relationLoaded($key)) {
            return $this->getRelation($key);
        }
        if ($key === 'meta') {
            return json_decode($this->attributes['meta'] ?? '{}', true);
        }

        return $this->attributes[$key] ?? null;
    }
}

function fleetops_entity_destination_item(?string $placeId): Entity
{
    $entity = new FleetOpsEntityDestinationFake();
    $entity->setRawAttributes([
        'uuid' => 'entity-uuid', 'public_id' => 'entity_qa1', 'name' => 'QA box', 'type' => 'box', 'description' => 'two boxes',
        'weight' => '2.5', 'weight_unit' => 'kg', 'length' => '32', 'width' => '24', 'height' => '10', 'dimensions_unit' => 'cm',
        'declared_value' => 150000, 'currency' => 'THB', 'photo_url' => 'https://files.test/box.jpg', 'meta' => '{"quantity":2}',
        'destination_uuid' => $placeId ? 'place-uuid' : null,
    ], true);
    $place = null;
    if ($placeId) {
        $place = new FleetOpsEntityDestinationPlaceFake();
        $place->setRawAttributes(['uuid' => 'place-uuid', 'public_id' => $placeId], true);
    }
    $entity->setRelation('destination', $place);
    $entity->setRelation('trackingNumber', null);
    $entity->setRelation('payload', null);

    return $entity;
}

function fleetops_entity_destination_json(Entity $entity, string $uri, string $namespace = ''): array
{
    $request = Request::create('/' . $uri, 'GET');
    $request->setRouteResolver(fn () => new FleetOpsEntityDestinationRoute($uri, $namespace));
    app()->instance('request', $request);

    return json_decode(json_encode((new EntityResource($entity))->resolve($request)), true);
}

test('on the driver API an item carries its stop as destination, with its details', function () {
    $item = fleetops_entity_destination_json(fleetops_entity_destination_item('place_eejr0qtunw'), 'driver/v1/orders/{id}');

    expect($item)->toMatchArray([
        'id' => 'entity_qa1', 'destination' => 'place_eejr0qtunw', 'description' => 'two boxes',
        'weight' => '2.5', 'weight_unit' => 'kg', 'length' => '32', 'width' => '24', 'height' => '10', 'dimensions_unit' => 'cm',
        'declared_value' => 150000, 'currency' => 'THB', 'photo_url' => 'https://files.test/box.jpg', 'meta' => ['quantity' => 2],
    ])->and($item)->not->toHaveKey('destination_uuid');
});

test('an item for the whole order has destination null', function () {
    $item = fleetops_entity_destination_json(fleetops_entity_destination_item(null), 'driver/v1/orders');

    expect($item)->toHaveKey('destination')->and($item['destination'])->toBeNull();
});

test('the public v1 API keeps destination; the console gets destination_uuid instead', function () {
    $public  = fleetops_entity_destination_json(fleetops_entity_destination_item('place_eejr0qtunw'), 'v1/orders/{id}', 'Fleetbase\FleetOps\Http\Controllers\Api\v1');
    $console = fleetops_entity_destination_json(fleetops_entity_destination_item('place_eejr0qtunw'), 'int/v1/orders/{id}', 'Fleetbase\FleetOps\Http\Controllers\Internal\v1');

    expect($public['destination'])->toBe('place_eejr0qtunw')
        ->and($console)->not->toHaveKey('destination')
        ->and($console['destination_uuid'])->toBe('place-uuid');
});
