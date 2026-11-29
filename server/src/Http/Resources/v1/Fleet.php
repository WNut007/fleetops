<?php

namespace Fleetbase\FleetOps\Http\Resources\v1;

use Fleetbase\FleetOps\Http\Resources\v1\Concerns\ResolvesPublicRelationFields;
use Fleetbase\Http\Resources\FleetbaseResource;
use Fleetbase\Support\Http;
use Fleetbase\Support\Resolve;

class Fleet extends FleetbaseResource
{
    use ResolvesPublicRelationFields;

    /**
     * Transform the resource into an array.
     *
     * @param \Illuminate\Http\Request $request
     *
     * @return array
     */
    public function toArray($request)
    {
        // The controller has already mapped these onto real relation names and
        // dropped anything outside the public allowlist, so they are safe to
        // hand to the loader. `subfleets` used to arrive here spelled exactly
        // that and reach `load('subfleets')`, which is not the relation —
        // the documented expansion raised instead of resolving. Relations the
        // fleet does not define are dropped as well: nested under another
        // response the request's `with` describes the parent, not the fleet.
        $with = $this->requestedRelations($request);

        if ($with !== []) {
            $this->loadMissing($with);
        }

        return $this->withCustomFields([
            'id'                    => $this->when(Http::isInternalRequest(), $this->id, $this->public_id),
            'uuid'                  => $this->when(Http::isInternalRequest(), $this->uuid),
            'public_id'             => $this->when(Http::isInternalRequest(), $this->public_id),
            'name'                  => $this->name,
            'color'                 => $this->color ?? null,
            'task'                  => $this->task ?? null,
            'status'                => $this->status ?? null,
            'photo_url'             => $this->photo_url,
            // Closures, not values: `when()` evaluates a plain second argument
            // eagerly, so each of these counts ran a query on every public
            // request that then discarded the result.
            'drivers_count'         => $this->when(Http::isInternalRequest(), fn () => $this->drivers_count),
            'drivers_online_count'  => $this->when(Http::isInternalRequest(), fn () => $this->drivers_online_count),
            'vehicles_count'        => $this->when(Http::isInternalRequest(), fn () => $this->vehicles_count),
            'vehicles_online_count' => $this->when(Http::isInternalRequest(), fn () => $this->vehicles_online_count),
            // Additive public identifiers. Always present, unchanged when the
            // object beside them is expanded, and never a substitute for it.
            'service_area_id'       => $this->publicIdForRelation('serviceArea', 'service_area_uuid'),
            'zone_id'               => $this->publicIdForRelation('zone', 'zone_uuid'),
            'vendor_id'             => $this->publicIdForRelation('vendor', 'vendor_uuid'),
            'parent_fleet_id'       => $this->publicIdForRelation('parentFleet', 'parent_fleet_uuid'),
            'photo_id'              => $this->publicIdForRelation('photo', 'image_uuid'),
            // The objects keep the shape they have always had: absent unless the
            // relation was loaded, an object when it was, never a string.
            'service_area'          => $this->publicRelationObject('serviceArea', $with, fn () => new ServiceArea($this->serviceArea)),
            'zone'                  => $this->publicRelationObject('zone', $with, fn () => new Zone($this->zone)),
            'vendor'                => $this->publicRelationObject('vendor', $with, fn () => new Vendor($this->vendor)),
            'parent_fleet'          => $this->publicRelationObject('parentFleet', $with, fn () => new ParentFleet($this->parentFleet)),
            'photo'                 => $this->publicRelationObject('photo', $with, fn () => Resolve::httpResourceForModel($this->photo)),
            'subfleets'             => $this->whenLoaded('subFleets', fn () => SubFleet::collection($this->subFleets)),
            'drivers'               => $this->whenLoaded('drivers', fn () => Driver::collection($this->loadedDrivers($request))),
            'vehicles'              => $this->whenLoaded('vehicles', fn () => Vehicle::collection($this->vehicles)),
            'updated_at'            => $this->updated_at,
            'created_at'            => $this->created_at,
        ]);
    }

    /**
     * Transform the resource into an webhook payload.
     *
     * @return array
     */
    public function toWebhookPayload()
    {
        return [
            'id'           => $this->public_id,
            'name'         => $this->name,
            'color'        => $this->color ?? null,
            'task'         => $this->task ?? null,
            'status'       => $this->status ?? null,
            'parent_fleet' => $this->when($this->parentFleet, data_get($this, 'parentFleet.public_id')),
            'service_area' => $this->when($this->serviceArea, data_get($this, 'serviceArea.public_id')),
            'zone'         => $this->when($this->zone, data_get($this, 'zone.public_id')),
            'vendor'       => $this->when($this->vendor, data_get($this, 'vendor.public_id')),
            'updated_at'   => $this->updated_at,
            'created_at'   => $this->created_at,
        ];
    }

    /**
     * The drivers that were eager-loaded with the fleet. This used to query them again for
     * every fleet together with every job they ever had, discarding the request's eager
     * loads and any constraint on them (the order panel's fleet list took 5-8 s). Console
     * requests still get each driver's jobs, but only unfinished ones unless the request
     * loaded jobs itself.
     */
    protected function loadedDrivers($request)
    {
        $drivers = $this->resource->getRelation('drivers');

        // Except for the live map panel (driver_jobs=count), which loads a driver's jobs when its row is opened
        $countOnly = (bool) $request->attributes->get(\Fleetbase\FleetOps\Http\Controllers\Internal\v1\FleetController::DRIVER_JOBS_COUNT_ONLY);

        if (!$countOnly && (Http::isInternalRequest() || $request->has('with.jobs')) && $drivers->isNotEmpty() && !$drivers->first()->relationLoaded('jobs')) {
            $drivers->load(['jobs' => fn ($jobs) => $jobs->whereNotIn('status', ['completed', 'canceled'])->with(\Fleetbase\FleetOps\Models\Order::FLEET_LIST_JOB_RELATIONS)]);
        }

        // Each driver's name comes from its user, and its vehicle's driver_name from the driver:
        // give them what is already here instead of a query per row.
        if ($drivers->isNotEmpty()) {
            $drivers->loadMissing('user');
            foreach ($drivers as $driver) {
                if ($driver->relationLoaded('vehicle') && $driver->vehicle) {
                    $driver->vehicle->setRelation('driver', $driver);
                }
            }
        }

        // Point loaded children back at their parents (tracking number -> its order or entity,
        // entity -> its payload), which the resources otherwise look up one by one.
        foreach ($drivers as $driver) {
            if (!$driver->relationLoaded('jobs')) {
                continue;
            }
            foreach ($driver->jobs as $job) {
                if ($job->relationLoaded('trackingNumber') && $job->trackingNumber) {
                    $job->trackingNumber->setRelation('owner', $job);
                }
                if ($job->relationLoaded('payload') && $job->payload && $job->payload->relationLoaded('entities')) {
                    foreach ($job->payload->entities as $entity) {
                        $entity->setRelation('payload', $job->payload);
                        if ($entity->relationLoaded('trackingNumber') && $entity->trackingNumber) {
                            $entity->trackingNumber->setRelation('owner', $entity);
                        }
                    }
                }
            }
        }

        // assigned_orders_count is read for every driver; count them in one query.
        if (Http::isInternalRequest() && $drivers->isNotEmpty() && !isset($drivers->first()->orders_count)) {
            $drivers->loadCount('orders');
        }

        return $drivers;
    }
}
