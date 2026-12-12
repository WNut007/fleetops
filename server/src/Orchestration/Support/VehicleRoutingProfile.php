<?php

namespace Fleetbase\FleetOps\Orchestration\Support;

/**
 * Valhalla costing per vehicle (owner decision 13 Dec 2026, fleetbase docs/routing-plan.md 9.1):
 * `truck` for vehicles with 6 wheels and up, `auto` for smaller ones.
 *
 * The wheel count is read, in this order, from:
 *   1. the size class the vehicle form and the reports use (`class`, e.g. "6 ล้อ", "18 ล้อ (เทรลเลอร์)", "4 ล้อจัมโบ้");
 *   2. `meta.wheels`;
 *   3. otherwise the gross vehicle weight (`gvwr` ≥ 7,500 kg counts as a truck) or a heavy body type.
 * Anything unknown is routed as `auto`, so a small vehicle is never kept off roads it may use.
 */
class VehicleRoutingProfile
{
    public const TRUCK = 'truck';
    public const AUTO  = 'auto';

    public const TRUCK_FROM_WHEELS = 6;
    public const TRUCK_FROM_GVWR_KG = 7500;

    /** Body types that are always heavy goods vehicles. */
    public const HEAVY_TYPES = ['trailer', 'container_truck', 'tanker', 'flatbed'];

    public static function wheels($vehicle): ?int
    {
        $class = trim((string) data_get($vehicle, 'class', ''));
        if ($class !== '' && preg_match('/(\d{1,2})\s*ล้อ|(\d{1,2})\s*-?\s*wheel/iu', $class, $m)) {
            return (int) ($m[1] !== '' ? $m[1] : $m[2]);
        }

        $meta = data_get($vehicle, 'meta');
        if (is_string($meta)) {
            $meta = json_decode($meta, true);
        }
        $wheels = data_get($meta, 'wheels');

        return is_numeric($wheels) ? (int) $wheels : null;
    }

    public static function for($vehicle): string
    {
        $wheels = static::wheels($vehicle);
        if ($wheels !== null) {
            return $wheels >= static::TRUCK_FROM_WHEELS ? static::TRUCK : static::AUTO;
        }

        $gvwr = data_get($vehicle, 'gvwr');
        if (is_numeric($gvwr) && (float) $gvwr >= static::TRUCK_FROM_GVWR_KG) {
            return static::TRUCK;
        }

        return in_array(strtolower((string) data_get($vehicle, 'type', '')), static::HEAVY_TYPES, true) ? static::TRUCK : static::AUTO;
    }
}
