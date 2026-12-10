<?php

namespace Fleetbase\FleetOps\Reporting\Definition;

use Fleetbase\FleetOps\Reporting\ReportText;

/**
 * One column of a standard report.
 *
 * `expression` is the SQL that produces the raw (stored) value, selected as `key`. The type decides how
 * the value is shown and exported: distances are stored in metres and shown in km, durations in seconds,
 * weights in kg, money in baht, dates as UTC datetimes shown in the company's time zone.
 */
class Column
{
    public const TEXT     = 'text';
    public const STATUS   = 'status';
    public const DATE     = 'date';      // local `Y-m-d` string produced in SQL
    public const MONTH    = 'month';     // local `Y-m` string produced in SQL
    public const DATETIME = 'datetime';  // UTC datetime, shown in local time
    public const INTEGER  = 'integer';
    public const DECIMAL  = 'decimal';
    public const DISTANCE = 'distance';  // metres → km
    public const WEIGHT   = 'weight';    // kg
    public const MONEY    = 'money';     // stored in minor units (satang, as the Money cast stores it), shown in baht
    public const PERCENT  = 'percent';
    public const HOURS    = 'hours';     // whole hours
    public const BOOLEAN  = 'boolean';

    public const NUMERIC = [self::INTEGER, self::DECIMAL, self::DISTANCE, self::WEIGHT, self::MONEY, self::PERCENT, self::HOURS];

    /** @var 'sum'|'none'|array{0: 'ratio', 1: string, 2: string, 3?: float} */
    public string|array $total;

    public bool $sortable = true;

    public bool $visible = true;

    /** Value written when the stored value is empty (a ReportText key). */
    public ?string $emptyText = null;

    /** ReportText key prefix that turns stored codes into labels (`vehicle_type.` + `truck`). */
    public ?string $valueLabels = null;

    /** @var string[]|null fixed value order, see rankBy() */
    public ?array $rank = null;

    public int $decimals;

    public function __construct(
        public readonly string $key,
        public readonly string $expression,
        public readonly string $type = self::TEXT,
        ?string $labelKey = null,
    ) {
        $this->labelKey = $labelKey ?? 'column.' . $key;
        $this->total    = in_array($type, [self::INTEGER, self::DISTANCE, self::WEIGHT, self::MONEY], true) ? 'sum' : 'none';
        $this->decimals = match ($type) {
            self::DISTANCE, self::PERCENT => 1,
            self::DECIMAL, self::MONEY    => 2,
            default                       => 0,
        };
    }

    public string $labelKey;

    public static function make(string $key, string $expression, string $type = self::TEXT, ?string $labelKey = null): self
    {
        return new self($key, $expression, $type, $labelKey);
    }

    public function total(string|array $total): self
    {
        $this->total = $total;

        return $this;
    }

    /** The column total is numerator total / denominator total × factor (e.g. km per litre). */
    public function ratioTotal(string $numerator, string $denominator, float $factor = 1.0): self
    {
        $this->total = ['ratio', $numerator, $denominator, $factor];

        return $this;
    }

    public function decimals(int $decimals): self
    {
        $this->decimals = $decimals;

        return $this;
    }

    public function sortable(bool $sortable = true): self
    {
        $this->sortable = $sortable;

        return $this;
    }

    public function hidden(): self
    {
        $this->visible = false;

        return $this;
    }

    public function whenEmpty(string $textKey): self
    {
        $this->emptyText = $textKey;

        return $this;
    }

    /**
     * Fixed sort order for known values (rows, groups and subtotals follow it); values not in the list come after
     * them. Not a text sort: "4 ล้อ" comes before "10 ล้อ" because the list says so.
     *
     * @param string[] $values
     */
    public function rankBy(array $values): self
    {
        $this->rank = array_values($values);

        return $this;
    }

    /** Position of a value in the rank list (values not listed: after all listed ones). */
    public function rankOf(mixed $value): int
    {
        $index = $this->rank === null || $value === null ? false : array_search((string) $value, $this->rank, true);

        return $index === false ? count($this->rank ?? []) : $index;
    }

    public function labelValues(string $prefix): self
    {
        $this->valueLabels = $prefix;

        return $this;
    }

    public function isNumeric(): bool
    {
        return in_array($this->type, self::NUMERIC, true);
    }

    public function summable(): bool
    {
        return $this->total !== 'none';
    }

    public function label(?string $locale = null): string
    {
        return ReportText::get($this->labelKey, [], $locale);
    }

    /**
     * The number an export cell holds: km for distances, everything else as stored.
     */
    public function exportNumber(mixed $value): int|float|null
    {
        if ($value === null || $value === '') {
            return null;
        }

        $number = (float) $value;

        return match ($this->type) {
            self::DISTANCE             => round($number / 1000, $this->decimals),
            self::MONEY                => round($number / 100, 2),
            self::INTEGER, self::HOURS => (int) round($number),
            default                    => round($number, max($this->decimals, 0)),
        };
    }

    public function toArray(?string $locale = null): array
    {
        return [
            'key'      => $this->key,
            'label'    => $this->label($locale),
            'type'     => $this->type,
            'numeric'  => $this->isNumeric(),
            'sortable' => $this->sortable,
            'visible'  => $this->visible,
            'total'    => $this->summable(),
            'decimals' => $this->decimals,
        ];
    }
}
