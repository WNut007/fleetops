<?php

namespace Fleetbase\FleetOps\Reporting\Support;

use Carbon\CarbonImmutable;
use Fleetbase\FleetOps\Reporting\ReportText;

/**
 * The date range every report run needs.
 *
 * The range is given as local calendar days (`Y-m-d`, inclusive) in the company's time zone and is
 * turned into a half-open UTC interval [start, end) for the query. It replaces row limits as the main
 * guard: within the range every row is returned, and the range itself may not be longer than the
 * company's maximum (3 years unless the company changed it).
 */
class DateRange
{
    public function __construct(
        public readonly CarbonImmutable $from,
        public readonly CarbonImmutable $to,
        public readonly string $timezone,
    ) {
    }

    /**
     * @throws ReportException when the range is missing, reversed or longer than $maxYears
     */
    public static function fromInput(mixed $from, mixed $to, string $timezone, int $maxYears, ?string $locale = null): self
    {
        if (!static::filled($from) || !static::filled($to)) {
            throw new ReportException(ReportText::get('error.date_range_required', [], $locale), 'date_range_required');
        }

        try {
            $start = CarbonImmutable::createFromFormat('!Y-m-d', substr((string) $from, 0, 10), $timezone);
            $end   = CarbonImmutable::createFromFormat('!Y-m-d', substr((string) $to, 0, 10), $timezone);
        } catch (\Throwable) {
            $start = $end = false;
        }

        if (!$start || !$end || $start->format('Y-m-d') !== substr((string) $from, 0, 10) || $end->format('Y-m-d') !== substr((string) $to, 0, 10)) {
            throw new ReportException(ReportText::get('error.date_range_invalid', [], $locale), 'date_range_invalid');
        }

        if ($start->greaterThan($end)) {
            throw new ReportException(ReportText::get('error.date_range_invalid', [], $locale), 'date_range_invalid');
        }

        // Inclusive range: 1 Jan 2024 – 31 Dec 2026 is exactly three years.
        if ($end->addDay()->greaterThan($start->addYears(max(1, $maxYears)))) {
            throw new ReportException(ReportText::get('error.date_range_too_long', ['years' => $maxYears], $locale), 'date_range_too_long');
        }

        return new self($start, $end, $timezone);
    }

    /** First instant of the range, in UTC, as stored in the database. */
    public function startUtc(): string
    {
        return $this->from->startOfDay()->utc()->format('Y-m-d H:i:s');
    }

    /** First instant after the range (exclusive end), in UTC. */
    public function endUtc(): string
    {
        return $this->to->addDay()->startOfDay()->utc()->format('Y-m-d H:i:s');
    }

    /** Offset of the company's time zone from UTC in minutes, at the start of the range. */
    public function offsetMinutes(): int
    {
        return intdiv($this->from->getOffset(), 60);
    }

    public function days(): int
    {
        return (int) $this->from->diffInDays($this->to) + 1;
    }

    public function toArray(): array
    {
        return ['from' => $this->from->format('Y-m-d'), 'to' => $this->to->format('Y-m-d'), 'timezone' => $this->timezone];
    }

    protected static function filled(mixed $value): bool
    {
        return is_string($value) && trim($value) !== '';
    }
}
