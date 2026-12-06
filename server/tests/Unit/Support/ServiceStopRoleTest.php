<?php

use Fleetbase\FleetOps\Flow\Activity;
use Fleetbase\FleetOps\Flow\Condition;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Models\Payload;
use Fleetbase\FleetOps\Models\Place;
use Fleetbase\FleetOps\Models\Waypoint;
use Fleetbase\FleetOps\Support\ResolvesOrderServiceStops;
use Illuminate\Support\Str;

/**
 * A multi-stop order's flow can take different steps at the pickup and at the drops: each stop
 * has a role, and a flow condition on `stop.role` reads the stop the step is for.
 */
class FleetOpsStopRolePlaceFake extends Place
{
    public function getAttribute($key)
    {
        return $this->relationLoaded($key) ? $this->getRelation($key) : ($this->attributes[$key] ?? null);
    }
}

class FleetOpsStopRolePayloadFake extends Payload
{
    public function getAttribute($key)
    {
        return $this->relationLoaded($key) ? $this->getRelation($key) : ($this->attributes[$key] ?? null);
    }

    public function loadMissing($relations)
    {
        return $this;
    }
}

class FleetOpsStopRoleWaypointFake extends Waypoint
{
    public function getAttribute($key)
    {
        return $this->relationLoaded($key) ? $this->getRelation($key) : ($this->attributes[$key] ?? null);
    }

    public function loadMissing($relations)
    {
        return $this;
    }
}

class FleetOpsStopRoleProbe
{
    use ResolvesOrderServiceStops {
        payloadServiceStops as public exposedPayloadServiceStops;
        serviceStopFlowFacts as public exposedServiceStopFlowFacts;
    }
}

function fleetops_stop_role_place(string $name): Place
{
    $place = new FleetOpsStopRolePlaceFake();
    $place->setRawAttributes(['uuid' => (string) Str::uuid(), 'public_id' => 'place_' . strtolower($name), 'name' => $name], true);

    return $place;
}

/** @param array<string, ?string> $waypoints name => waypoint type */
function fleetops_stop_role_payload(?string $pickup, array $waypoints, ?string $dropoff = null): Payload
{
    $payload = new FleetOpsStopRolePayloadFake();
    $payload->setRawAttributes(['uuid' => (string) Str::uuid()], true);
    $payload->setRelation('pickup', $pickup ? fleetops_stop_role_place($pickup) : null);
    $payload->setRelation('dropoff', $dropoff ? fleetops_stop_role_place($dropoff) : null);

    $index   = 0;
    $markers = collect($waypoints)->map(function (?string $type, string $name) use ($payload, &$index) {
        $place  = fleetops_stop_role_place($name);
        $marker = new FleetOpsStopRoleWaypointFake();
        $marker->setRawAttributes(['uuid' => (string) Str::uuid(), 'payload_uuid' => $payload->uuid, 'place_uuid' => $place->uuid, 'order' => $index++, 'type' => $type], true);
        $marker->setRelation('place', $place);

        return $marker;
    })->values();
    $payload->setRelation('waypointMarkers', $markers);
    $payload->setRelation('waypoints', $markers->map(fn ($marker) => $marker->place));

    return $payload;
}

function fleetops_stop_roles(Payload $payload): array
{
    return (new FleetOpsStopRoleProbe())->exposedPayloadServiceStops($payload)
        ->map(fn (array $stop) => $stop['place']->name . ':' . $stop['role'])
        ->all();
}

/** enroute → arrived (pickup only) → picked_up; enroute → delivered (drops only) */
function fleetops_stop_role_flow(): array
{
    $onlyAt = fn (string $operator) => [['type' => 'if', 'conditions' => [['field' => 'stop.role', 'operator' => $operator, 'value' => 'pickup']]]];

    return [
        'enroute'   => ['code' => 'enroute', 'activities' => ['arrived', 'delivered'], 'logic' => []],
        'arrived'   => ['code' => 'arrived', 'activities' => ['picked_up'], 'logic' => $onlyAt('equal')],
        'picked_up' => ['code' => 'picked_up', 'activities' => [], 'logic' => [], 'complete' => true],
        'delivered' => ['code' => 'delivered', 'activities' => [], 'logic' => $onlyAt('notEqual'), 'complete' => true],
    ];
}

test('a console-style order (waypoints only) starts at a pickup: its first waypoint', function () {
    $payload = fleetops_stop_role_payload(null, ['CENTRALWORLD' => 'dropoff', 'SIAM' => 'dropoff', 'EMQ' => null]);

    expect(fleetops_stop_roles($payload))->toBe(['CENTRALWORLD:pickup', 'SIAM:dropoff', 'EMQ:dropoff']);
});

test('with a payload pickup, the pickup is the pickup and every waypoint is a drop', function () {
    $payload = fleetops_stop_role_payload('CENTRALWORLD', ['SIAM' => 'dropoff', 'EMQ' => 'dropoff']);

    expect(fleetops_stop_roles($payload))->toBe(['CENTRALWORLD:pickup', 'SIAM:dropoff', 'EMQ:dropoff']);
});

test('a waypoint typed pickup is a pickup; with a dropoff the first waypoint is not one by position', function () {
    $payload = fleetops_stop_role_payload(null, ['A' => 'dropoff', 'B' => 'pickup'], 'END');

    expect(fleetops_stop_roles($payload))->toBe(['A:dropoff', 'B:pickup', 'END:dropoff']);
});

test('a stop condition reads the stop facts, never the order', function () {
    $order     = new Order();
    $condition = new Condition(['field' => 'stop.role', 'operator' => 'equal', 'value' => 'pickup']);
    $probe     = new FleetOpsStopRoleProbe();

    expect($condition->eval($order, ['stop' => ['role' => 'pickup']]))->toBeTrue()
        ->and($condition->eval($order, ['stop' => ['role' => 'dropoff']]))->toBeFalse()
        ->and($condition->eval($order))->toBeFalse()
        ->and($probe->exposedServiceStopFlowFacts(['type' => 'waypoint', 'role' => 'pickup', 'sequence' => 1]))->toBe(['stop' => ['role' => 'pickup', 'type' => 'waypoint', 'sequence' => 1]])
        ->and($probe->exposedServiceStopFlowFacts(['type' => 'pickup', 'sequence' => 1])['stop']['role'])->toBe('pickup')
        ->and($probe->exposedServiceStopFlowFacts(null))->toBe([]);
});

test('one flow: heading to the pickup offers arrived then picked up; a drop offers delivered', function () {
    $flow    = fleetops_stop_role_flow();
    $order   = new Order();
    $enroute = new Activity($flow['enroute'], $flow);
    $arrived = new Activity($flow['arrived'], $flow);
    $codes   = fn ($activities) => $activities->map(fn (Activity $activity) => $activity->code)->values()->all();

    expect($codes($enroute->getNext($order, ['stop' => ['role' => 'pickup']])))->toBe(['arrived'])
        ->and($codes($arrived->getNext($order, ['stop' => ['role' => 'pickup']])))->toBe(['picked_up'])
        ->and($codes($enroute->getNext($order, ['stop' => ['role' => 'dropoff']])))->toBe(['delivered'])
        // a step for the whole order (no stop) behaves like a drop
        ->and($codes($enroute->getNext($order)))->toBe(['delivered']);
});
