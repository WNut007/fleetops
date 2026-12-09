<?php

namespace Fleetbase\FleetOps\Reporting\Support;

use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\ReportText;
use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\Query\Builder;

/**
 * "ขนาดรถ": the vehicle's `class` (the company's standard sizes such as "6 ล้อ"), or, when class is empty,
 * the Thai label of its `type`. One SQL expression is used for the column, the filter, sorting and
 * group-by, so a filter value is exactly what the table and the exports show.
 */
class VehicleSize
{
    /** The standard sizes, in the order filters list them (other class values follow, A–Z). */
    public const STANDARD = ['4 ล้อ', '4 ล้อจัมโบ้', '6 ล้อ', '10 ล้อ', '12 ล้อ', '18 ล้อ (เทรลเลอร์)', '22 ล้อ (หัวลาก+หาง)', 'อื่นๆ'];

    /** Vehicle type codes of the vehicle form, labelled when class is empty. */
    public const TYPES = ['truck', 'van', 'trailer', 'motorbike', 'motorcycle', 'car', 'reefer', 'container_truck', 'tanker', 'box_truck', 'flatbed', 'pickup', 'bus', 'forklift', 'ev', 'hybrid', 'charging_trailer'];

    /**
     * SQL for the size of the vehicle aliased `$alias` (NULL when it has neither class nor type).
     */
    public static function expression(string $alias = 'v', ?string $locale = null): string
    {
        $class = "TRIM(COALESCE({$alias}.class, ''))";
        $cases = '';
        foreach (self::TYPES as $type) {
            $cases .= ' WHEN ' . static::quote($type) . ' THEN ' . static::quote(ReportText::get('vehicle_type.' . $type, [], $locale));
        }

        return "CASE WHEN {$class} <> '' THEN {$class} ELSE CASE LOWER({$alias}.type){$cases} ELSE NULLIF(TRIM(COALESCE({$alias}.type, '')), '') END END";
    }

    /**
     * Filter options: the sizes the company's vehicles have, standard sizes first in their order.
     */
    public static function options(ConnectionInterface $connection, ReportContext $context): array
    {
        $values = $connection->table('vehicles as v')
            ->where('v.company_uuid', $context->companyUuid)
            ->whereNull('v.deleted_at')
            ->selectRaw(static::expression('v', $context->locale) . ' as size')
            ->distinct()
            ->pluck('size')
            ->filter(fn ($size) => $size !== null && $size !== '')
            ->map(fn ($size) => (string) $size)
            ->unique()
            ->all();

        return array_map(fn ($size) => ['value' => $size, 'label' => $size], static::sort($values));
    }

    /** Standard sizes first (in STANDARD order), then the rest in Thai dictionary order. */
    public static function sort(array $sizes): array
    {
        $collator = class_exists(\Collator::class) ? new \Collator('th_TH') : null;
        usort($sizes, function ($a, $b) use ($collator) {
            $ia = array_search($a, self::STANDARD, true);
            $ib = array_search($b, self::STANDARD, true);
            if ($ia !== false || $ib !== false) {
                return ($ia === false ? PHP_INT_MAX : $ia) <=> ($ib === false ? PHP_INT_MAX : $ib);
            }

            return $collator ? $collator->compare($a, $b) : strcmp($a, $b);
        });

        return array_values($sizes);
    }

    /** Keep rows whose vehicle size is one of the chosen values. */
    public static function filter(string $alias = 'v'): \Closure
    {
        return function (Builder $query, array $values, ReportContext $context) use ($alias) {
            $query->whereRaw('(' . static::expression($alias, $context->locale) . ') IN (' . implode(', ', array_fill(0, count($values), '?')) . ')', array_values($values));
        };
    }

    protected static function quote(string $value): string
    {
        return "'" . str_replace("'", "''", $value) . "'";
    }
}
