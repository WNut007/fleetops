<?php

namespace Fleetbase\FleetOps\Reporting\Support;

use Carbon\CarbonImmutable;
use Fleetbase\FleetOps\Reporting\Definition\Column;
use Fleetbase\FleetOps\Reporting\ReportText;

/**
 * Turns stored values into what people read: the same Thai date format as the console's tables
 * ("9 ธ.ค. 2026 06:46", 24 h, Christian-era year), distances in km, money with 2 decimals, statuses as
 * the shared status labels. Used for the on-screen table, the totals row, the KPI strip and PDF / CSV.
 * Excel gets real numbers and dates instead (see XlsxExporter).
 */
class Formatter
{
    public const THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

    public function __construct(public readonly string $timezone = 'Asia/Bangkok', public readonly string $locale = 'th')
    {
    }

    public function column(Column $column, mixed $value): string
    {
        if ($value === null || $value === '') {
            return ReportText::get($column->emptyText ?? 'none', [], $this->locale);
        }

        return match ($column->type) {
            Column::STATUS                                                                   => ReportText::status((string) $value, $this->locale),
            Column::DATE                                                                     => $this->date((string) $value),
            Column::MONTH                                                                    => $this->month((string) $value),
            Column::DATETIME                                                                 => $this->dateTime((string) $value),
            Column::BOOLEAN                                                                  => ReportText::get(((bool) $value) ? 'yes' : 'no', [], $this->locale),
            Column::DISTANCE                                                                 => $this->number((float) $value / 1000, $column->decimals),
            Column::MONEY                                                                    => $this->number((float) $value / 100, $column->decimals),
            Column::INTEGER, Column::DECIMAL, Column::WEIGHT, Column::PERCENT, Column::HOURS => $this->number((float) $value, $column->decimals),
            default                                                                          => $this->label($column, (string) $value),
        };
    }

    protected function label(Column $column, string $value): string
    {
        if ($column->valueLabels !== null && ReportText::has($column->valueLabels . strtolower($value), $this->locale)) {
            return ReportText::get($column->valueLabels . strtolower($value), [], $this->locale);
        }

        return $value;
    }

    public function number(float|int|null $value, int $decimals = 0): string
    {
        if ($value === null) {
            return ReportText::get('none', [], $this->locale);
        }

        return number_format((float) $value, $decimals, '.', ',');
    }

    /** `2026-12-09` → `9 ธ.ค. 2026`. */
    public function date(string $value): string
    {
        $date = CarbonImmutable::createFromFormat('!Y-m-d', substr($value, 0, 10), $this->timezone);

        return $date ? $this->dayMonthYear($date) : $value;
    }

    /** `2026-12` → `ธ.ค. 2026`. */
    public function month(string $value): string
    {
        $date = CarbonImmutable::createFromFormat('!Y-m', substr($value, 0, 7), $this->timezone);
        if (!$date) {
            return $value;
        }

        return $this->locale === 'th' ? self::THAI_MONTHS[$date->month - 1] . ' ' . $date->year : $date->format('M Y');
    }

    /** A UTC datetime → `9 ธ.ค. 2026 06:46` in the company's time zone. */
    public function dateTime(string $value): string
    {
        try {
            $date = CarbonImmutable::parse($value, 'UTC')->setTimezone($this->timezone);
        } catch (\Throwable) {
            return $value;
        }

        return $this->dayMonthYear($date) . ' ' . $date->format('H:i');
    }

    public function now(CarbonImmutable $now): string
    {
        return $this->dateTime($now->utc()->format('Y-m-d H:i:s'));
    }

    /** `1 ธ.ค. 2026 – 9 ธ.ค. 2026`. */
    public function range(DateRange $range): string
    {
        return $this->date($range->from->format('Y-m-d')) . ' – ' . $this->date($range->to->format('Y-m-d'));
    }

    /** A number of hours as `3 วัน 4 ชม.` / `5 ชม.`. */
    public function age(int|float|null $hours): string
    {
        if ($hours === null) {
            return ReportText::get('none', [], $this->locale);
        }

        $hours = (int) round($hours);
        $days  = intdiv($hours, 24);
        $rest  = $hours % 24;
        $parts = [];
        if ($days > 0) {
            $parts[] = $days . ' ' . ReportText::get('unit.days', [], $this->locale);
        }
        if ($rest > 0 || $parts === []) {
            $parts[] = $rest . ' ' . ReportText::get('unit.hours', [], $this->locale);
        }

        return implode(' ', $parts);
    }

    protected function dayMonthYear(CarbonImmutable $date): string
    {
        return $this->locale === 'th'
            ? $date->day . ' ' . self::THAI_MONTHS[$date->month - 1] . ' ' . $date->year
            : $date->format('j M Y');
    }
}
