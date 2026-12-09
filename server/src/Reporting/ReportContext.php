<?php

namespace Fleetbase\FleetOps\Reporting;

use Carbon\CarbonImmutable;
use Fleetbase\FleetOps\Reporting\Support\DateRange;
use Fleetbase\FleetOps\Reporting\Support\SqlDialect;

/**
 * Who a report runs for and over which days, and the SQL dialect of the connection it runs on (set by
 * the runner, so templates can build time expressions that work on MySQL and on SQLite in tests).
 */
class ReportContext
{
    public readonly CarbonImmutable $now;

    public SqlDialect $sql;

    public function __construct(
        public readonly string $companyUuid,
        public readonly DateRange $range,
        public readonly string $locale = 'th',
        ?CarbonImmutable $now = null,
        public readonly ?string $companyName = null,
    ) {
        $this->now = $now ?? CarbonImmutable::now('UTC');
        $this->sql = new SqlDialect();
    }

    /** Local `Y-m-d` of a UTC datetime expression. */
    public function localDate(string $expression): string
    {
        return $this->sql->localDate($expression, $this->range->offsetMinutes());
    }

    public function hoursSince(string $expression): string
    {
        return $this->sql->hoursSince($expression, $this->nowUtc());
    }

    public function timezone(): string
    {
        return $this->range->timezone;
    }

    public function nowUtc(): string
    {
        return $this->now->utc()->format('Y-m-d H:i:s');
    }
}
