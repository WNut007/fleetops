<?php

use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Models\Payload;
use Fleetbase\FleetOps\Models\Place;
use Fleetbase\FleetOps\Models\Proof;
use Fleetbase\FleetOps\Models\TrackingStatus;
use Fleetbase\FleetOps\Models\Waypoint;
use Fleetbase\FleetOps\Support\ResolvesOrderServiceStops;
use Fleetbase\FleetOps\Support\ServiceStopState;
use Illuminate\Support\Carbon;
use Illuminate\Support\Str;

/**
 * Multi-drop rules for the driver app: the driver may finish drops out of order, a stop can ask
 * for its own proof of delivery, and a proof only counts for its own order and stop.
 */
class FleetOpsMultiDropPlaceFake extends Place
{
    public function getAttribute($key)
    {
        return $this->relationLoaded($key) ? $this->getRelation($key) : ($this->attributes[$key] ?? null);
    }
}

class FleetOpsMultiDropPayloadFake extends Payload
{
    public function getAttribute($key)
    {
        return $this->relationLoaded($key) ? $this->getRelation($key) : ($this->attributes[$key] ?? null);
    }

    public function loadMissing($relations)
    {
        return $this;
    }

    public function saveQuietly(array $options = [])
    {
        return true;
    }
}

class FleetOpsMultiDropWaypointFake extends Waypoint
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

class FleetOpsMultiDropProbe
{
    use ResolvesOrderServiceStops {
        nextIncompleteServiceStop as public exposedNextIncompleteServiceStop;
        serviceStopProofRequirement as public exposedServiceStopProofRequirement;
        serviceStopProofRefusal as public exposedServiceStopProofRefusal;
    }

    /** @var array<string, TrackingStatus> */
    public array $statuses = [];

    protected function trackingNumberStatus(string $trackingNumberUuid): ?TrackingStatus
    {
        return $this->statuses[$trackingNumberUuid] ?? null;
    }
}

function fleetops_multidrop_place(string $key): Place
{
    $place = new FleetOpsMultiDropPlaceFake();
    $place->setRawAttributes(['uuid' => (string) Str::uuid(), 'public_id' => "place_{$key}", 'name' => $key], true);

    return $place;
}

/** Pickup + drops a..d (stop records with their own tracking numbers). */
function fleetops_multidrop_payload(): Payload
{
    $payload = new FleetOpsMultiDropPayloadFake();
    $payload->setRawAttributes(['uuid' => (string) Str::uuid(), 'company_uuid' => 'company_test', 'pickup_tracking_number_uuid' => 'tn_pickup', 'current_waypoint_uuid' => null], true);
    $payload->setRelation('pickup', fleetops_multidrop_place('pickup'));
    $payload->setRelation('dropoff', null);

    $places = collect(['a', 'b', 'c', 'd'])->map(fn ($key) => fleetops_multidrop_place($key));
    $payload->setRelation('waypoints', $places);
    $payload->setRelation('waypointMarkers', $places->values()->map(function (Place $place, int $index) use ($payload) {
        $marker = new FleetOpsMultiDropWaypointFake();
        $marker->setRawAttributes([
            'uuid'                 => (string) Str::uuid(),
            'public_id'            => 'waypoint_' . $place->name,
            'payload_uuid'         => $payload->uuid,
            'place_uuid'           => $place->uuid,
            'order'                => $index,
            'tracking_number_uuid' => 'tn_' . $place->name,
            'pod_required'         => 1,
            'pod_method'           => 'signature',
        ], true);
        $marker->setRelation('place', $place);

        return $marker;
    }));

    return $payload;
}

function fleetops_multidrop_order(Payload $payload): Order
{
    $order = new Order();
    $order->setRawAttributes(['uuid' => (string) Str::uuid(), 'status' => 'started'], true);

    return $order;
}

function fleetops_multidrop_done(FleetOpsMultiDropProbe $probe, string ...$stops): void
{
    foreach ($stops as $stop) {
        $status = new TrackingStatus();
        $status->setRawAttributes(['uuid' => (string) Str::uuid(), 'code' => 'DELIVERED', 'complete' => true], true);
        $probe->statuses['tn_' . $stop] = $status;
    }
}

function fleetops_multidrop_current(Payload $payload, string $stop): void
{
    $place                          = $stop === 'pickup' ? $payload->pickup : $payload->waypoints->firstWhere('name', $stop);
    $payload->current_waypoint_uuid = $place->uuid;
}

test('the next stop is the next unfinished one after the current stop', function () {
    $payload = fleetops_multidrop_payload();
    $probe   = new FleetOpsMultiDropProbe();
    fleetops_multidrop_done($probe, 'pickup', 'b');
    fleetops_multidrop_current($payload, 'a');

    expect($probe->exposedNextIncompleteServiceStop(fleetops_multidrop_order($payload), $payload)['place']->name)->toBe('c');
});

test('after the last drop the next stop wraps to an earlier unfinished drop', function () {
    $payload = fleetops_multidrop_payload();
    $probe   = new FleetOpsMultiDropProbe();
    fleetops_multidrop_done($probe, 'pickup', 'b', 'c', 'd');
    fleetops_multidrop_current($payload, 'd');

    expect($probe->exposedNextIncompleteServiceStop(fleetops_multidrop_order($payload), $payload)['place']->name)->toBe('a');
});

test('without a recorded finish of the current stop the next stop never goes back', function () {
    $payload = fleetops_multidrop_payload();
    $probe   = new FleetOpsMultiDropProbe();
    fleetops_multidrop_done($probe, 'pickup', 'b', 'c');
    fleetops_multidrop_current($payload, 'd');

    // d's step could not be recorded: forward-only, so the order can still complete
    expect($probe->exposedNextIncompleteServiceStop(fleetops_multidrop_order($payload), $payload))->toBeNull();
});

test('there is no next stop when every other stop is finished, so the order can complete', function () {
    $payload = fleetops_multidrop_payload();
    $probe   = new FleetOpsMultiDropProbe();
    fleetops_multidrop_done($probe, 'pickup', 'a', 'b', 'c');
    fleetops_multidrop_current($payload, 'd');

    expect($probe->exposedNextIncompleteServiceStop(fleetops_multidrop_order($payload), $payload))->toBeNull();
});

test('a stop record can ask for its own proof of delivery; endpoints never do', function () {
    $payload = fleetops_multidrop_payload();
    $probe   = new FleetOpsMultiDropProbe();
    $marker  = $payload->waypointMarkers->first();

    expect($probe->exposedServiceStopProofRequirement(['type' => 'waypoint', 'waypoint' => $marker]))->toBe([true, 'signature'])
        ->and($probe->exposedServiceStopProofRequirement(['type' => 'pickup', 'waypoint' => null]))->toBe([false, null])
        ->and($probe->exposedServiceStopProofRequirement(null))->toBe([false, null]);

    $marker->pod_required = 0;
    expect($probe->exposedServiceStopProofRequirement(['type' => 'waypoint', 'waypoint' => $marker]))->toBe([false, null]);
});

test('a proof only counts for its own order and for its own stop or the whole order', function () {
    $payload = fleetops_multidrop_payload();
    $order   = fleetops_multidrop_order($payload);
    $probe   = new FleetOpsMultiDropProbe();
    $markerA = $payload->waypointMarkers[0];
    $markerB = $payload->waypointMarkers[1];
    $stopB   = ['type' => 'waypoint', 'place' => $markerB->place, 'waypoint' => $markerB];
    $proof   = fn (?string $orderUuid, ?string $subjectUuid) => tap(new Proof(), fn ($p) => $p->setRawAttributes(['uuid' => (string) Str::uuid(), 'order_uuid' => $orderUuid, 'subject_uuid' => $subjectUuid], true));

    expect($probe->exposedServiceStopProofRefusal($order, $proof('another-order', $markerB->uuid), $stopB))->toBe('Proof does not belong to this order.')
        ->and($probe->exposedServiceStopProofRefusal($order, $proof($order->uuid, $markerA->uuid), $stopB))->toBe('Proof does not belong to this stop.')
        ->and($probe->exposedServiceStopProofRefusal($order, $proof($order->uuid, $markerB->uuid), $stopB))->toBeNull()
        ->and($probe->exposedServiceStopProofRefusal($order, $proof($order->uuid, $markerB->place_uuid), $stopB))->toBeNull()
        ->and($probe->exposedServiceStopProofRefusal($order, $proof($order->uuid, $order->uuid), $stopB))->toBeNull()
        ->and($probe->exposedServiceStopProofRefusal($order, $proof($order->uuid, $markerA->uuid)))->toBeNull()
        ->and($probe->exposedServiceStopProofRefusal($order, ['not', 'a', 'proof'], $stopB))->toBe('Proof does not belong to this order.');
});

test('a stop shows when it was finished only once its latest status finished it', function () {
    $status = (new TrackingStatus())->setDateFormat('Y-m-d H:i:s');
    $status->setRawAttributes(['complete' => true, 'created_at' => '2026-12-06 03:05:00'], true);
    $open = (new TrackingStatus())->setDateFormat('Y-m-d H:i:s');
    $open->setRawAttributes(['complete' => false, 'created_at' => '2026-12-06 03:00:00'], true);

    expect(ServiceStopState::completedAt($status))->toBe(Carbon::parse('2026-12-06 03:05:00')->toIso8601String())
        ->and(ServiceStopState::completedAt($open))->toBeNull()
        ->and(ServiceStopState::completedAt(null))->toBeNull();
});
