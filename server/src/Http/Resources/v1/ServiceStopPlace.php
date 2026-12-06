<?php

namespace Fleetbase\FleetOps\Http\Resources\v1;

use Fleetbase\FleetOps\Support\ServiceStopState;

/**
 * A payload's pickup/drop-off place with the stop state of its own tracking number (tracking,
 * status, status_code, complete, completed_at), like a waypoint carries. The state is read when
 * the resource is serialized, not when it is built.
 */
class ServiceStopPlace extends Place
{
    public function __construct($resource, protected ?string $trackingNumberUuid = null)
    {
        parent::__construct($resource);
    }

    public function toArray($request)
    {
        return array_merge(parent::toArray($request), ServiceStopState::fromTrackingNumberUuid($this->trackingNumberUuid));
    }
}
