<?php

namespace Fleetbase\FleetOps\Reporting\Templates;

use Fleetbase\FleetOps\Reporting\Definition\Column;
use Fleetbase\FleetOps\Reporting\Definition\Filter;
use Fleetbase\FleetOps\Reporting\Definition\Grouping;
use Fleetbase\FleetOps\Reporting\Definition\Kpi;
use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\ReportText;
use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\Query\Builder;

/**
 * A standard report, defined in code and offered to every company. Users cannot change a template;
 * they can only copy it into the builder as their own report.
 *
 * A template gives the runner a base query (tables, joins and the company scope, no selects), the SQL
 * of its columns, the expression its date range applies to, and its filters, groupings and KPIs. Row
 * templates return one row per record (`rowId()` breaks sort ties); aggregate templates also return
 * `aggregateBy()` expressions and one row per group of records (per vehicle, per carrier...).
 */
abstract class ReportTemplate
{
    /** Safety net only: the date range is the real guard. */
    public const DEFAULT_MAX_ROWS = 100000;

    abstract public function key(): string;

    /** Catalogue group: operations | fleet | carriers | finance. */
    abstract public function group(): string;

    /** UTC datetime expression the date range applies to. */
    abstract public function dateExpression(): string;

    /** Tables, joins and the company scope. The runner adds the date range, filters and selects. */
    abstract public function baseQuery(ConnectionInterface $connection, ReportContext $context): Builder;

    /** @return Column[] */
    abstract public function columns(ReportContext $context): array;

    /** Unique, stable expression used to break sort ties (and part of aggregateBy() for aggregates). */
    abstract public function rowId(): string;

    /** @return string[]|null GROUP BY expressions for aggregate templates, null for row templates */
    public function aggregateBy(): ?array
    {
        return null;
    }

    /** @return Filter[] */
    public function filters(): array
    {
        return [];
    }

    /** @return Grouping[] */
    public function groupings(): array
    {
        return [];
    }

    public function defaultGrouping(): ?string
    {
        return null;
    }

    /** @return Kpi[] */
    public function kpis(ReportContext $context): array
    {
        return [];
    }

    /** @return array{0: string, 1: 'asc'|'desc'} column key and direction */
    abstract public function defaultSort(): array;

    public function maxRows(): int
    {
        return static::DEFAULT_MAX_ROWS;
    }

    /** False when the template applies the date range itself (e.g. inside per-vehicle subqueries). */
    public function appliesDateRange(): bool
    {
        return true;
    }

    public function available(): bool
    {
        return true;
    }

    public function title(?string $locale = null): string
    {
        return ReportText::get('template.' . $this->key() . '.title', [], $locale);
    }

    public function description(?string $locale = null): string
    {
        return ReportText::get('template.' . $this->key() . '.description', [], $locale);
    }

    /**
     * A builder report (core query_config) that starts the user's own copy of this template, or null
     * when the template's data cannot be expressed in the builder.
     */
    public function builderConfig(): ?array
    {
        return null;
    }

    public function isAggregate(): bool
    {
        return $this->aggregateBy() !== null;
    }

    public function column(ReportContext $context, string $key): ?Column
    {
        foreach ($this->columns($context) as $column) {
            if ($column->key === $key) {
                return $column;
            }
        }

        return null;
    }

    public function grouping(?string $key): ?Grouping
    {
        if ($key === null || $key === '' || $key === 'none') {
            return null;
        }

        foreach ($this->groupings() as $grouping) {
            if ($grouping->key === $key) {
                return $grouping;
            }
        }

        return null;
    }

    public function filter(string $key): ?Filter
    {
        foreach ($this->filters() as $filter) {
            if ($filter->key === $key) {
                return $filter;
            }
        }

        return null;
    }
}
