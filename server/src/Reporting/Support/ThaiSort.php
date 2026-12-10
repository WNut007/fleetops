<?php

namespace Fleetbase\FleetOps\Reporting\Support;

/**
 * Thai dictionary order for text the reports sort in PHP (filter options, group lists): intl's
 * Collator('th_TH') when the extension is there, otherwise a plain byte comparison.
 *
 * Rows paged by the database keep the database's order; this is for lists PHP holds whole.
 */
class ThaiSort
{
    protected static ?\Collator $collator = null;

    protected static bool $resolved = false;

    public static function collator(): ?\Collator
    {
        if (!static::$resolved) {
            static::$resolved = true;
            if (class_exists(\Collator::class)) {
                $collator         = new \Collator('th_TH');
                static::$collator = intl_is_failure($collator->getErrorCode()) ? null : $collator;
            }
        }

        return static::$collator;
    }

    public static function compare(?string $a, ?string $b): int
    {
        $a        = (string) $a;
        $b        = (string) $b;
        $collator = static::collator();
        $result   = $collator ? $collator->compare($a, $b) : false;

        return $result === false ? strcmp($a, $b) : $result;
    }

    /** Sort strings. */
    public static function sort(array $values): array
    {
        usort($values, [static::class, 'compare']);

        return array_values($values);
    }

    /** Sort `[value, label]` options by label. */
    public static function options(array $options, string $key = 'label'): array
    {
        usort($options, fn ($a, $b) => static::compare($a[$key] ?? null, $b[$key] ?? null));

        return array_values($options);
    }

    /** For tests: forget the resolved collator (e.g. to exercise the fallback). */
    public static function reset(?bool $useCollator = null): void
    {
        static::$resolved = $useCollator === false;
        static::$collator = null;
    }
}
