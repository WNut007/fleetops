<?php

namespace Fleetbase\FleetOps\Reporting;

use Fleetbase\FleetOps\Reporting\Definition\Column;
use Fleetbase\FleetOps\Reporting\Definition\Grouping;
use Fleetbase\FleetOps\Reporting\Support\Formatter;
use Fleetbase\FleetOps\Reporting\Support\ReportException;
use Fleetbase\FleetOps\Reporting\Support\SqlDialect;
use Fleetbase\FleetOps\Reporting\Support\ThaiSort;
use Fleetbase\FleetOps\Reporting\Templates\ReportTemplate;
use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\Query\Builder;

/**
 * Runs a standard report: every row in the date range, paged on screen, with sorting, a totals row,
 * group subtotals and the KPI strip; or all rows in order for an export.
 *
 * Every query is built over the same derived table `r` (the template's rows after the date range and
 * filters), so the page, the count, the totals, the subtotals and the KPIs always agree.
 */
class ReportRunner
{
    public const EXPORT_CHUNK = 10000;

    protected SqlDialect $dialect;

    public function __construct(protected ConnectionInterface $connection)
    {
        $this->dialect = new SqlDialect(static::driverName($connection));
    }

    public static function driverName(ConnectionInterface $connection): string
    {
        $driver = method_exists($connection, 'getDriverName') ? $connection->getDriverName() : null;
        if (!$driver && method_exists($connection, 'getPdo')) {
            $driver = $connection->getPdo()->getAttribute(\PDO::ATTR_DRIVER_NAME);
        }

        return $driver ?: 'mysql';
    }

    /**
     * The template as the console needs it to draw the report page: columns, filters with their
     * options, groupings, KPI labels, default sort.
     */
    public function definition(ReportTemplate $template, ReportContext $context): array
    {
        $context->sql       = $this->dialect;
        [$sort, $direction] = $template->defaultSort();

        return [
            'key'              => $template->key(),
            'group'            => $template->group(),
            'title'            => $template->title($context->locale),
            'description'      => $template->description($context->locale),
            'badge'            => ReportText::get('badge.standard', [], $context->locale),
            'columns'          => array_map(fn (Column $c) => $c->toArray($context->locale), $template->columns($context)),
            'filters'          => array_map(fn ($f) => $f->toArray($this->connection, $context), $template->filters()),
            'groupings'        => array_map(fn (Grouping $g) => $g->toArray($context->locale), $template->groupings()),
            'default_grouping' => $template->defaultGrouping(),
            'kpis'             => array_map(fn ($k) => $k->toArray($context->locale), $template->kpis($context)),
            'default_sort'     => ['column' => $sort, 'direction' => $direction],
            'per_page_options' => ReportRequest::PER_PAGE_OPTIONS,
            'copyable'         => $template->builderConfig() !== null,
        ];
    }

    /**
     * One page of the report with its totals, the subtotals of the groups on the page and the KPIs.
     */
    public function run(ReportTemplate $template, ReportContext $context, ReportRequest $request): array
    {
        $context->sql = $this->dialect;
        $formatter    = new Formatter($context->timezone(), $context->locale);
        $grouping     = $this->resolveGrouping($template, $request);
        $columns      = $this->selectedColumns($template, $context, $request);
        $rows         = $this->rowsQuery($template, $context, $request, $grouping);

        $total    = $this->count($rows);
        $lastPage = max(1, (int) ceil($total / $request->perPage));
        $page     = min($request->page, $lastPage);

        $pageRows = $this->ordered($template, $context, $request, $grouping, $rows)
            ->offset(($page - 1) * $request->perPage)
            ->limit($request->perPage)
            ->get()
            ->map(fn ($row) => (array) $row)
            ->all();

        $allColumns = $template->columns($context);
        $groups     = [];
        if ($grouping) {
            $groupValues = array_values(array_unique(array_map(fn ($row) => $row['__group'] ?? null, $pageRows), SORT_REGULAR));
            $groups      = $this->subtotals($rows, $allColumns, $grouping, $template, $context, $formatter, $groupValues);
        }

        return [
            'columns'  => array_map(fn (Column $c) => $c->toArray($context->locale), $columns),
            'rows'     => array_map(fn (array $row) => $this->presentRow($row, $columns, $formatter), $pageRows),
            'groups'   => $groups,
            'totals'   => $this->presentTotals($this->totals($rows, $allColumns), $columns, $formatter, $context),
            'kpis'     => $this->kpis($template, $context, $request, $formatter),
            'grouping' => $grouping?->key,
            'sort'     => ['column' => $this->sortColumn($template, $context, $request)->key, 'direction' => $this->sortDirection($template, $request)],
            'range'    => $context->range->toArray() + ['label' => $formatter->range($context->range)],
            'meta'     => [
                'total'     => $total,
                'page'      => $page,
                'per_page'  => $request->perPage,
                'last_page' => $lastPage,
                'from'      => $total === 0 ? 0 : ($page - 1) * $request->perPage + 1,
                'to'        => min($total, $page * $request->perPage),
            ],
        ];
    }

    /** Number of rows the report has in the range (all pages). */
    public function total(ReportTemplate $template, ReportContext $context, ReportRequest $request): int
    {
        return $this->count($this->rowsQuery($template, $context, $request, $this->resolveGrouping($template, $request)));
    }

    /**
     * @throws ReportException when the report has more rows than the template's hard cap
     */
    public function assertWithinCap(ReportTemplate $template, ReportContext $context, int $total): void
    {
        if ($total > $template->maxRows()) {
            throw new ReportException(ReportText::get('error.row_cap', ['count' => number_format($total), 'cap'   => number_format($template->maxRows())], $context->locale), 'row_cap');
        }
    }

    /**
     * Everything an export needs: the columns, every row in order (generated in chunks so memory stays
     * flat), the subtotals of every group and the totals row.
     *
     * @return array{columns: Column[], rows: \Generator, groups: array, totals: array, grouping: ?Grouping, total: int, kpis: array}
     */
    public function export(ReportTemplate $template, ReportContext $context, ReportRequest $request): array
    {
        $context->sql = $this->dialect;
        $formatter    = new Formatter($context->timezone(), $context->locale);
        $grouping     = $this->resolveGrouping($template, $request);
        $columns      = $this->selectedColumns($template, $context, $request);
        $rows         = $this->rowsQuery($template, $context, $request, $grouping);
        $total        = $this->count($rows);

        $this->assertWithinCap($template, $context, $total);

        $allColumns = $template->columns($context);

        return [
            'columns'  => $columns,
            'rows'     => $this->chunked($this->ordered($template, $context, $request, $grouping, $rows)),
            'groups'   => $grouping ? $this->subtotals($rows, $allColumns, $grouping, $template, $context, $formatter, null) : [],
            'totals'   => $this->totals($rows, $allColumns),
            'grouping' => $grouping,
            'total'    => $total,
            'kpis'     => $this->kpis($template, $context, $request, $formatter),
        ];
    }

    /**
     * The template's rows after the date range and filters, with every column selected under its key,
     * plus `__group` (the group value) and `__id` (sort tiebreak).
     */
    public function rowsQuery(ReportTemplate $template, ReportContext $context, ReportRequest $request, ?Grouping $grouping): Builder
    {
        $context->sql = $this->dialect;
        $query        = $template->baseQuery($this->connection, $context);
        $date         = $template->dateExpression();

        if ($template->appliesDateRange()) {
            $query->whereRaw("{$date} >= ?", [$context->range->startUtc()])
                ->whereRaw("{$date} < ?", [$context->range->endUtc()]);
        }

        foreach ($template->filters() as $filter) {
            $filter->apply($query, $request->filters[$filter->key] ?? null, $context);
        }

        $grammar = $this->connection->getQueryGrammar();
        foreach ($template->columns($context) as $column) {
            $query->selectRaw($column->expression . ' as ' . $grammar->wrap($column->key));
        }
        $query->selectRaw($template->rowId() . ' as ' . $grammar->wrap('__id'));

        $groupExpression = $grouping ? $this->groupExpression($template, $context, $grouping) : null;
        if ($groupExpression !== null) {
            $query->selectRaw($groupExpression . ' as ' . $grammar->wrap('__group'));
        }

        if ($template->isAggregate()) {
            $by = $template->aggregateBy();
            if ($groupExpression !== null) {
                $by[] = $groupExpression;
            }
            $query->groupByRaw(implode(', ', $by));
        }

        return $query;
    }

    protected function groupExpression(ReportTemplate $template, ReportContext $context, Grouping $grouping): string
    {
        $offset = $context->range->offsetMinutes();

        return match (true) {
            $grouping->key === Grouping::DATE  => $this->dialect->localDate($template->dateExpression(), $offset),
            $grouping->key === Grouping::MONTH => $this->dialect->localMonth($template->dateExpression(), $offset),
            default                            => $template->column($context, $grouping->column)?->expression ?? 'NULL',
        };
    }

    protected function resolveGrouping(ReportTemplate $template, ReportRequest $request): ?Grouping
    {
        if ($request->grouping === null) {
            return $template->grouping($template->defaultGrouping());
        }

        return $template->grouping($request->grouping);
    }

    /** @return Column[] */
    protected function selectedColumns(ReportTemplate $template, ReportContext $context, ReportRequest $request): array
    {
        $columns = $template->columns($context);
        if ($request->columns === null) {
            return array_values(array_filter($columns, fn (Column $c) => $c->visible));
        }

        $chosen = array_values(array_filter($columns, fn (Column $c) => in_array($c->key, $request->columns, true)));

        return $chosen !== [] ? $chosen : array_values(array_filter($columns, fn (Column $c) => $c->visible));
    }

    protected function derived(Builder $rows): Builder
    {
        return $this->connection->query()->fromSub($rows, 'r');
    }

    protected function count(Builder $rows): int
    {
        return (int) $this->derived($rows)->count();
    }

    protected function sortColumn(ReportTemplate $template, ReportContext $context, ReportRequest $request): Column
    {
        $column = $request->sort ? $template->column($context, $request->sort) : null;
        if ($column && $column->sortable) {
            return $column;
        }

        return $template->column($context, $template->defaultSort()[0]);
    }

    protected function sortDirection(ReportTemplate $template, ReportRequest $request): string
    {
        return $request->sort ? $request->direction : $template->defaultSort()[1];
    }

    protected function ordered(ReportTemplate $template, ReportContext $context, ReportRequest $request, ?Grouping $grouping, Builder $rows): Builder
    {
        $query     = $this->derived($rows)->select('r.*');
        $column    = $this->sortColumn($template, $context, $request);
        $direction = $this->sortDirection($template, $request);

        if ($grouping) {
            // Groups follow the sort when the user sorts by the grouped column itself.
            $groupDirection = ($grouping->column !== null && $grouping->column === $column->key) || ($grouping->isTime() && $column->type === Column::DATE) ? $direction : 'asc';
            $groupColumn    = $grouping->column ? $template->column($context, $grouping->column) : null;
            $this->orderByRank($query, 'r.__group', $groupColumn && $groupColumn->rank ? $this->groupOrder($rows, $groupColumn) : null, $groupDirection);
            $query->orderBy('r.__group', $groupDirection);
        }

        $this->orderByRank($query, 'r.' . $column->key, $column->rank, $direction);

        return $query->orderBy('r.' . $column->key, $direction)->orderBy('r.__id', $direction);
    }

    /**
     * Every value of a ranked group column in the order the group list shows them: the fixed rank, then Thai
     * dictionary order. The database alone would put the values outside the rank in its own text order.
     *
     * @return string[]
     */
    protected function groupOrder(Builder $rows, Column $column): array
    {
        $values = $this->derived($rows)->whereNotNull('r.__group')->distinct()->pluck('r.__group')->map(fn ($value) => (string) $value)->all();
        usort($values, fn ($a, $b) => ($column->rankOf($a) <=> $column->rankOf($b)) ?: ThaiSort::compare($a, $b));

        return $values;
    }

    /**
     * Order by a fixed rank (Column::rankBy): listed values in list order, all others after them
     * (then by the value itself, from the next orderBy). A no-op without a rank.
     *
     * @param string[]|null $rank
     */
    protected function orderByRank(Builder $query, string $reference, ?array $rank, string $direction): void
    {
        if (!$rank) {
            return;
        }

        // Empty values (no vehicle...) after everything else.
        $wrapped = $query->getGrammar()->wrap($reference);
        $sql     = 'CASE WHEN ' . $wrapped . ' IS NULL THEN ' . (count($rank) + 1);
        foreach (array_keys($rank) as $index) {
            $sql .= ' WHEN ' . $wrapped . ' = ? THEN ' . $index;
        }
        $sql .= ' ELSE ' . count($rank) . ' END ' . ($direction === 'desc' ? 'desc' : 'asc');

        $query->orderByRaw($sql, $rank);
    }

    protected function chunked(Builder $ordered): \Generator
    {
        $offset = 0;
        do {
            $chunk = (clone $ordered)->offset($offset)->limit(static::EXPORT_CHUNK)->get();
            foreach ($chunk as $row) {
                yield (array) $row;
            }
            $offset += static::EXPORT_CHUNK;
        } while ($chunk->count() === static::EXPORT_CHUNK);
    }

    /**
     * SUM of every numeric column plus the row count. Ratio totals are derived from these sums.
     *
     * @param Column[] $columns
     */
    protected function totals(Builder $rows, array $columns, ?string $groupBy = null, ?\Closure $scope = null): array
    {
        $grammar = $this->connection->getQueryGrammar();
        $query   = $this->derived($rows)->selectRaw('COUNT(*) as ' . $grammar->wrap('__count'));

        foreach ($columns as $column) {
            if ($column->isNumeric()) {
                $query->selectRaw('SUM(r.' . $grammar->wrap($column->key) . ') as ' . $grammar->wrap($column->key));
            }
        }

        if ($groupBy !== null) {
            $query->addSelect('r.' . $groupBy)->groupBy('r.' . $groupBy);
            $scope?->__invoke($query);

            return $query->get()->map(fn ($row) => (array) $row)->all();
        }

        return (array) ($query->first() ?? []);
    }

    /**
     * Subtotals per group, keyed by the group value, for the given groups (null = all groups).
     */
    protected function subtotals(Builder $rows, array $allColumns, Grouping $grouping, ReportTemplate $template, ReportContext $context, Formatter $formatter, ?array $groupValues): array
    {
        $scope = null;
        if ($groupValues !== null) {
            $values  = array_values(array_filter($groupValues, fn ($v) => $v !== null));
            $hasNull = count($values) !== count($groupValues);
            $scope   = function (Builder $query) use ($values, $hasNull) {
                $query->where(function (Builder $q) use ($values, $hasNull) {
                    $q->whereIn('r.__group', $values === [] ? ['__none__'] : $values);
                    if ($hasNull) {
                        $q->orWhereNull('r.__group');
                    }
                });
            };
        }

        $groupColumn = $grouping->column ? $template->column($context, $grouping->column) : null;
        $groups      = [];
        foreach ($this->totals($rows, $allColumns, '__group', $scope) as $row) {
            $value = $row['__group'] ?? null;
            $label = match (true) {
                $grouping->key === Grouping::DATE  => $value ? $formatter->date((string) $value) : ReportText::get('none', [], $context->locale),
                $grouping->key === Grouping::MONTH => $value ? $formatter->month((string) $value) : ReportText::get('none', [], $context->locale),
                $groupColumn !== null              => $formatter->column($groupColumn, $value),
                default                            => (string) $value,
            };

            $groups[] = [
                'value'  => $value,
                'label'  => $label,
                'count'  => (int) $row['__count'],
                'totals' => $this->presentTotals($row, $allColumns, $formatter, $context),
            ];
        }

        // Ranked columns (e.g. ขนาดรถ) in their fixed order; other text groups in Thai dictionary order. Empty last.
        if (!$grouping->isTime()) {
            usort($groups, function ($a, $b) use ($groupColumn) {
                if (($a['value'] === null) !== ($b['value'] === null)) {
                    return $a['value'] === null ? 1 : -1;
                }
                $order = $groupColumn ? $groupColumn->rankOf($a['value']) <=> $groupColumn->rankOf($b['value']) : 0;

                return $order !== 0 ? $order : ThaiSort::compare($a['label'], $b['label']);
            });
        }

        return $groups;
    }

    /**
     * @param Column[] $columns
     */
    public function presentTotals(array $sums, array $columns, Formatter $formatter, ReportContext $context): array
    {
        $raw     = ['__count' => (int) ($sums['__count'] ?? 0)];
        $display = [];

        foreach ($columns as $column) {
            $value = $this->totalValue($column, $sums);
            if ($value === null) {
                continue;
            }
            $raw[$column->key]     = $value;
            $display[$column->key] = $formatter->column($column, $value);
        }

        return ['values' => $raw, 'display' => $display, 'count' => $raw['__count']];
    }

    public function totalValue(Column $column, array $sums): int|float|null
    {
        if ($column->total === 'sum') {
            return isset($sums[$column->key]) ? (float) $sums[$column->key] : 0;
        }

        if (is_array($column->total) && $column->total[0] === 'ratio') {
            $numerator   = (float) ($sums[$column->total[1]] ?? 0);
            $denominator = (float) ($sums[$column->total[2]] ?? 0);

            return $denominator == 0.0 ? null : $numerator / $denominator * ($column->total[3] ?? 1.0);
        }

        return null;
    }

    /**
     * @param Column[] $columns
     */
    protected function presentRow(array $row, array $columns, Formatter $formatter): array
    {
        $values  = [];
        $display = [];
        foreach ($columns as $column) {
            $values[$column->key]  = $row[$column->key] ?? null;
            $display[$column->key] = $formatter->column($column, $row[$column->key] ?? null);
        }

        return ['id' => $row['__id'] ?? null, 'group' => $row['__group'] ?? null, 'values' => $values, 'display' => $display];
    }

    protected function kpis(ReportTemplate $template, ReportContext $context, ReportRequest $request, Formatter $formatter): array
    {
        $kpis = $template->kpis($context);
        if ($kpis === []) {
            return [];
        }

        $grammar = $this->connection->getQueryGrammar();
        $query   = $this->derived($this->rowsQuery($template, $context, $request, null));
        foreach ($kpis as $kpi) {
            $query->selectRaw($kpi->expression . ' as ' . $grammar->wrap($kpi->key));
        }
        $values = (array) ($query->first() ?? []);

        return array_map(function ($kpi) use ($values, $formatter, $context) {
            $value   = $values[$kpi->key] ?? null;
            $column  = Column::make($kpi->key, '', $kpi->type);
            if ($kpi->decimals !== null) {
                $column->decimals($kpi->decimals);
            }

            return $kpi->toArray($context->locale) + [
                'value'   => $value === null ? null : (float) $value,
                'display' => $kpi->type === Column::HOURS ? $formatter->age($value === null ? null : (float) $value) : $formatter->column($column, $value),
            ];
        }, $kpis);
    }
}
