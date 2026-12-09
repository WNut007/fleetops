<?php

namespace Fleetbase\FleetOps\Reporting\Definition;

use Fleetbase\FleetOps\Reporting\ReportText;

/**
 * A way to group report rows (date, month, customer, vehicle, driver) with a subtotal per group.
 *
 * `date` and `month` group on the report's date expression in the company's time zone; any other
 * grouping groups on the SQL expression of one of the report's columns.
 */
class Grouping
{
    public const DATE  = 'date';
    public const MONTH = 'month';

    public function __construct(
        public readonly string $key,
        public readonly ?string $column = null,
        public readonly string $labelKey = '',
    ) {
    }

    public static function date(): self
    {
        return new self(self::DATE, null, 'group.date');
    }

    public static function month(): self
    {
        return new self(self::MONTH, null, 'group.month');
    }

    /** Group on the expression of the given column. */
    public static function byColumn(string $key, string $column): self
    {
        return new self($key, $column, 'group.' . $key);
    }

    public function isTime(): bool
    {
        return $this->column === null;
    }

    public function toArray(?string $locale = null): array
    {
        // `column`: the column the groups repeat (hidden on screen while grouped); time groupings repeat `date`.
        return ['key' => $this->key, 'label' => ReportText::get($this->labelKey, [], $locale), 'column' => $this->column ?? ($this->key === self::DATE ? 'date' : null)];
    }
}
