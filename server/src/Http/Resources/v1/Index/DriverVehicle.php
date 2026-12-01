<?php

namespace Fleetbase\FleetOps\Http\Resources\v1\Index;

use Fleetbase\FleetOps\Support\Utils;
use Fleetbase\Http\Resources\FleetbaseResource;
use Fleetbase\Support\Http;

/**
 * The vehicle nested in a live-map driver: only what the map, its tooltips and the driver
 * panel show. Marked as an index resource so the console reloads the full vehicle before it
 * is viewed in a vehicle panel or edited (vehicle-actions reloadIndexResource).
 */
class DriverVehicle extends FleetbaseResource
{
    /**
     * Transform the resource into an array.
     *
     * @param \Illuminate\Http\Request $request
     */
    public function toArray($request): array
    {
        $isInternal = Http::isInternalRequest();

        return [
            'id'           => $this->when($isInternal, $this->id, $this->public_id),
            'uuid'         => $this->when($isInternal, $this->uuid),
            'public_id'    => $this->when($isInternal, $this->public_id),
            'name'         => $this->name,
            'display_name' => $this->when($isInternal, $this->display_name),
            'plate_number' => $this->plate_number,
            'photo_url'    => $this->photo_url,
            'status'       => $this->status,
            'location'     => Utils::castPoint($this->location),
            'online'       => (bool) data_get($this, 'online', false),
            // The map drawer's position history labels a driver by its vehicle's devices
            // (utils/trackable-option); same compact shape as Index\Vehicle.
            'devices'      => $this->whenLoaded('devices', fn () => $this->devices->map(
                fn ($device) => [
                    'id'            => $device->uuid,
                    'uuid'          => $device->uuid,
                    'public_id'     => $device->public_id,
                    'name'          => $device->name,
                    'display_name'  => $device->display_name,
                    'device_id'     => $device->device_id,
                    'serial_number' => $device->serial_number,
                    'imei'          => $device->imei,
                    'provider'      => $device->provider,
                    'status'        => $device->status,
                ]
            )->values()->all()),
            'meta'         => [
                '_index_resource' => true,
            ],
        ];
    }
}
