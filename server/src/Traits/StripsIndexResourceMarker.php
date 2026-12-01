<?php

namespace Fleetbase\FleetOps\Traits;

/**
 * `_index_resource` is a response-only marker: compact list payloads (live map, index tables) set it
 * in `meta` so the console reloads the full record before it is shown in a panel or edited. It must
 * never be stored: whatever a client sends, it is removed from `meta` on every create / update.
 */
trait StripsIndexResourceMarker
{
    public const INDEX_RESOURCE_MARKER = '_index_resource';

    public static function bootStripsIndexResourceMarker(): void
    {
        static::saving(function ($model) {
            $model->stripIndexResourceMarker();
        });
    }

    /**
     * Removes the marker from this model's meta, if it is there.
     */
    public function stripIndexResourceMarker(): void
    {
        if (!array_key_exists('meta', $this->getAttributes())) {
            return;
        }

        $meta  = $this->getAttribute('meta');
        $clean = static::withoutIndexResourceMarker($meta);
        if ($clean !== $meta) {
            $this->setAttribute('meta', $clean);
        }
    }

    /**
     * The meta value without the marker (arrays, objects and JSON strings; anything else as is).
     */
    public static function withoutIndexResourceMarker(mixed $meta): mixed
    {
        if (is_string($meta)) {
            $decoded = json_decode($meta, true);
            if (is_array($decoded) && array_key_exists(self::INDEX_RESOURCE_MARKER, $decoded)) {
                unset($decoded[self::INDEX_RESOURCE_MARKER]);

                return $decoded;
            }

            return $meta;
        }

        if (is_array($meta) && array_key_exists(self::INDEX_RESOURCE_MARKER, $meta)) {
            unset($meta[self::INDEX_RESOURCE_MARKER]);

            return $meta;
        }

        if (is_object($meta) && property_exists($meta, self::INDEX_RESOURCE_MARKER)) {
            $meta = clone $meta;
            unset($meta->{self::INDEX_RESOURCE_MARKER});

            return $meta;
        }

        return $meta;
    }
}
