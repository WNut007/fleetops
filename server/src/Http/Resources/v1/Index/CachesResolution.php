<?php

namespace Fleetbase\FleetOps\Http\Resources\v1\Index;

/**
 * A resource instance resolves its output once: list rows that share it (ResolvesOncePerRequest)
 * all embed the same, already computed, array.
 */
trait CachesResolution
{
    private ?array $resolvedOnce = null;

    public function resolve($request = null)
    {
        return $this->resolvedOnce ??= parent::resolve($request);
    }
}
