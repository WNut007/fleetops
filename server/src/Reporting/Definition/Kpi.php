<?php

namespace Fleetbase\FleetOps\Reporting\Definition;

use Fleetbase\FleetOps\Reporting\ReportText;

/**
 * One number in the KPI strip above a report. `expression` is an aggregate over the report rows, which
 * the runner exposes as the derived table `r` (so `SUM(r.stops)`, `COUNT(*)`...).
 */
class Kpi
{
    public function __construct(
        public readonly string $key,
        public readonly string $expression,
        public readonly string $type = Column::INTEGER,
        public readonly ?string $unitKey = null,
        public readonly ?int $decimals = null,
    ) {
    }

    public static function make(string $key, string $expression, string $type = Column::INTEGER, ?string $unitKey = null, ?int $decimals = null): self
    {
        return new self($key, $expression, $type, $unitKey, $decimals);
    }

    public function toArray(?string $locale = null): array
    {
        return [
            'key'   => $this->key,
            'label' => ReportText::get('kpi.' . $this->key, [], $locale),
            'unit'  => $this->unitKey ? ReportText::get($this->unitKey, [], $locale) : null,
            'type'  => $this->type,
        ];
    }
}
