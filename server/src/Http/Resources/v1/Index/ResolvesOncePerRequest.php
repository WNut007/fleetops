<?php

namespace Fleetbase\FleetOps\Http\Resources\v1\Index;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * List rows share their eager-loaded related models: Eloquent gives every row with the same key one
 * instance (the driver and vehicle of all of a driver's jobs, the few warehouses most payloads pick up
 * from). Their nested resources were serialized again for every row (~2 ms a row on the live map's
 * 765 driver jobs). Rows now get one resource per model and class for the request, and that resource
 * (see CachesResolution) computes its output once. Nested resources stay lazy: they still resolve
 * when the response is encoded.
 *
 * Kept on the request in a WeakMap, so it lasts for one response and never across requests (Octane).
 */
trait ResolvesOncePerRequest
{
    public const SHARED_RESOURCES = 'fleetops.index_shared_resources';

    protected static function sharedResource(Request $request, string $resourceClass, Model $model): JsonResource
    {
        $shared = $request->attributes->get(static::SHARED_RESOURCES);
        if (!$shared instanceof \WeakMap) {
            $shared = new \WeakMap();
            $request->attributes->set(static::SHARED_RESOURCES, $shared);
        }

        $byClass = $shared[$model] ?? [];
        if (!isset($byClass[$resourceClass])) {
            $byClass[$resourceClass] = new $resourceClass($model);
            $shared[$model]          = $byClass;
        }

        return $byClass[$resourceClass];
    }
}
