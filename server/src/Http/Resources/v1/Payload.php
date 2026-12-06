<?php

namespace Fleetbase\FleetOps\Http\Resources\v1;

use Fleetbase\FleetOps\Support\ServiceStopState;
use Fleetbase\FleetOps\Support\Utils;
use Fleetbase\Http\Resources\FleetbaseResource;
use Fleetbase\Models\Model;
use Fleetbase\Support\Http;
use Illuminate\Support\Collection;

class Payload extends FleetbaseResource
{
    /**
     * Transform the resource into an array.
     *
     * @param \Illuminate\Http\Request $request
     *
     * @return array
     */
    public function toArray($request)
    {
        $withRouteETA = $request->has('with_route_eta');

        return [
            'id'                           => $this->when(Http::isInternalRequest(), $this->id, $this->public_id),
            'uuid'                         => $this->when(Http::isInternalRequest(), $this->uuid),
            'public_id'                    => $this->when(Http::isInternalRequest(), $this->public_id),
            'current_waypoint_uuid'        => $this->when(Http::isInternalRequest(), $this->current_waypoint_uuid),
            'pickup_uuid'                  => $this->when(Http::isInternalRequest(), $this->pickup_uuid),
            'pickup_tracking_number_uuid'  => $this->when(Http::isInternalRequest(), $this->pickup_tracking_number_uuid),
            'dropoff_uuid'                 => $this->when(Http::isInternalRequest(), $this->dropoff_uuid),
            'dropoff_tracking_number_uuid' => $this->when(Http::isInternalRequest(), $this->dropoff_tracking_number_uuid),
            'return_uuid'                  => $this->when(Http::isInternalRequest(), $this->return_uuid),
            'return_tracking_number_uuid'  => $this->when(Http::isInternalRequest(), $this->return_tracking_number_uuid),
            // every non-console API (v1 and driver/v1): the stop the driver is heading to (place id)
            'current_waypoint'             => $this->when(!Http::isInternalRequest() && $this->currentWaypoint, data_get($this, 'currentWaypoint.public_id')),
            'pickup'                       => $this->getPlace($this->pickup, false, 'pickup_tracking_number_uuid'),
            'dropoff'                      => $this->getPlace($this->dropoff, false, 'dropoff_tracking_number_uuid'),
            'return'                       => new Place($this->return),
            'waypoints'                    => Waypoint::collection($this->getWaypoints($withRouteETA)),
            'entities'                     => Entity::collection($this->entities),
            'cod_amount'                   => $this->cod_amount ?? null,
            'cod_currency'                 => $this->cod_currency ?? null,
            'cod_payment_method'           => $this->cod_payment_method ?? null,
            'payment_method'               => $this->payment_method ?? null,
            'meta'                         => data_get($this, 'meta', Utils::createObject()),
            'updated_at'                   => $this->updated_at,
            'created_at'                   => $this->created_at,
        ];
    }

    /**
     * The place; outside the console a pickup/drop-off also carries its stop state (tracking,
     * status, status_code, complete, completed_at) like the waypoints do, from its own tracking
     * number. That number exists once the stop has had a step (multi-stop orders).
     */
    private function getPlace(?Model $place, bool $withRouteETA = false, ?string $trackingNumberColumn = null): Place|array
    {
        if ($place && $withRouteETA) {
            $place->eta = $this->tracker()->getWaypointETA($place);
        }

        $resource = new Place($place);
        if (!$place || !$trackingNumberColumn || Http::isInternalRequest()) {
            return $resource;
        }

        return array_merge($resource->resolve(request()), ServiceStopState::fromTrackingNumberUuid($this->{$trackingNumberColumn}));
    }

    private function getWaypoints(bool $withRouteETA = false): Collection
    {
        if ($this->waypoints instanceof Collection) {
            return $this->waypoints->map(function ($waypoint) use ($withRouteETA) {
                $waypoint->payload_uuid = $this->uuid;
                if ($withRouteETA) {
                    $waypoint->eta = $this->tracker()->getWaypointETA($waypoint);
                }

                return $waypoint;
            });
        }

        return collect();
    }

    /**
     * Transform the resource into an webhook payload.
     *
     * @return array
     */
    public function toWebhookPayload()
    {
        return [
            'id'                 => $this->public_id,
            'pickup'             => new Place($this->pickup),
            'dropoff'            => new Place($this->dropoff),
            'return'             => new Place($this->return),
            'waypoints'          => static::waypoints($this->waypoints),
            'entities'           => Entity::collection($this->entities ?? []),
            'cod_amount'         => $this->cod_amount ?? null,
            'cod_currency'       => $this->cod_currency ?? null,
            'cod_payment_method' => $this->cod_payment_method ?? null,
            'meta'               => data_get($this, 'meta', Utils::createObject()),
            'updated_at'         => $this->updated_at,
            'created_at'         => $this->created_at,
        ];
    }
}
