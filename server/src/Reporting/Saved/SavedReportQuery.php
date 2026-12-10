<?php

namespace Fleetbase\FleetOps\Reporting\Saved;

use Fleetbase\FleetOps\Reporting\Definition\Column;
use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\ReportText;
use Fleetbase\FleetOps\Reporting\Support\Formatter;
use Fleetbase\FleetOps\Reporting\Support\ReportException;
use Fleetbase\Support\Reporting\ReportQueryConverter;
use Fleetbase\Support\Reporting\ReportSchemaRegistry;
use Illuminate\Database\Query\Builder;
use Illuminate\Support\Facades\DB;

/**
 * A saved builder report (core `reports.query_config`) run under the report centre's rules, without
 * patching core-api:
 *  - the saved row limit is dropped when the config is read (old reports were saved with `limit: 50`);
 *    nothing is written back, so no data migration;
 *  - every run needs a date range, applied to the root table's date column;
 *  - the screen pages on the server; exports stream every row of the range.
 *
 * Company scoping, joins, column allow-lists and the SQL of computed columns stay core's.
 */
class SavedReportQuery extends ReportQueryConverter
{
    /** Root-table columns a date range may apply to, in order of preference when none is saved. */
    public const DATE_COLUMNS = ['created_at', 'scheduled_at', 'opened_at', 'submitted_at', 'completed_at', 'started_at', 'updated_at'];

    protected string $dateColumn;

    public function __construct(ReportSchemaRegistry $registry, array $queryConfig, protected ReportContext $context)
    {
        parent::__construct($registry, static::normalizeConfig($queryConfig));
        $this->dateColumn = $this->resolveDateColumn($registry);
    }

    /**
     * The config as the report centre runs it: no row limit or offset (a saved limit, including the
     * builder's old default of 50, is treated as "no limit").
     */
    public static function normalizeConfig(array $config): array
    {
        unset($config['limit'], $config['offset']);

        return $config;
    }

    public function dateColumn(): string
    {
        return $this->dateColumn;
    }

    /** The full query (date range applied), unpaged. */
    public function query(): Builder
    {
        try {
            $this->validateQueryConfig();
            $query = $this->buildQuery();
        } catch (\InvalidArgumentException|\RuntimeException $e) {
            throw new ReportException($e->getMessage(), 'invalid_report', 422);
        }

        $root = $this->queryConfig['table']['name'];

        return $query
            ->where("{$root}.{$this->dateColumn}", '>=', $this->context->range->startUtc())
            ->where("{$root}.{$this->dateColumn}", '<', $this->context->range->endUtc());
    }

    /** @return Column[] keyed by result key */
    public function columns(): array
    {
        $columns = [];
        foreach ($this->getSelectedColumns() as $selected) {
            $key = (string) $selected['name'];
            if (isset($columns[$key])) {
                continue;
            }
            $type          = static::columnType((string) ($selected['type'] ?? 'string'), (string) ($selected['column_name'] ?? $key));
            $labelKey      = ReportText::has('column.' . $key, $this->context->locale) ? 'column.' . $key : (string) ($selected['label'] ?? $key);
            $column        = Column::make($key, '', $type, $labelKey);
            $column->total = in_array($type, [Column::INTEGER, Column::DECIMAL], true) && !str_ends_with($key, '_id') ? 'sum' : 'none';
            $columns[$key] = $column;
        }

        return $columns;
    }

    public function total(): int
    {
        return (int) DB::query()->fromSub($this->query(), 'r')->count();
    }

    /**
     * One page for the screen.
     */
    public function page(int $page, int $perPage): array
    {
        $formatter = new Formatter($this->context->timezone(), $this->context->locale);
        $columns   = $this->columns();
        $total     = $this->total();
        $lastPage  = max(1, (int) ceil($total / $perPage));
        $page      = min(max(1, $page), $lastPage);
        $rows      = $this->query()->limit($perPage)->offset(($page - 1) * $perPage)->get();

        return [
            'columns' => array_values(array_map(fn (Column $c) => $c->toArray($this->context->locale), $columns)),
            'rows'    => $rows->map(fn ($row) => $this->present((array) $row, $columns, $formatter))->all(),
            'totals'  => $this->presentTotals($this->sums($columns), $columns, $formatter),
            'range'   => $this->context->range->toArray() + ['label' => $formatter->range($this->context->range), 'column' => $this->dateColumn],
            'meta'    => [
                'total'     => $total,
                'page'      => $page,
                'per_page'  => $perPage,
                'last_page' => $lastPage,
                'from'      => $total ? ($page - 1) * $perPage + 1 : 0,
                'to'        => min($total, $page * $perPage),
            ],
        ];
    }

    /**
     * Every row for an export, in the shape ReportRunner::export() returns.
     */
    public function exportRows(int $chunk = 1000): array
    {
        $columns = $this->columns();
        $total   = $this->total();

        return [
            'columns'  => array_values($columns),
            'rows'     => $this->stream($chunk),
            'groups'   => [],
            'totals'   => $this->sums($columns) + ['__count' => $total],
            'grouping' => null,
            'total'    => $total,
            'kpis'     => [],
        ];
    }

    protected function stream(int $chunk): \Generator
    {
        for ($offset = 0;; $offset += $chunk) {
            $rows = $this->query()->limit($chunk)->offset($offset)->get();
            foreach ($rows as $row) {
                yield (array) $row;
            }
            if ($rows->count() < $chunk) {
                return;
            }
        }
    }

    protected function sums(array $columns): array
    {
        $select = ['COUNT(*) AS __count'];
        foreach ($columns as $key => $column) {
            if ($column->summable() && preg_match('/^[A-Za-z0-9_]+$/', $key)) {
                $select[] = 'SUM(r.' . $key . ') AS ' . $key;
            }
        }

        return (array) DB::query()->fromSub($this->query(), 'r')->selectRaw(implode(', ', $select))->first();
    }

    protected function present(array $row, array $columns, Formatter $formatter): array
    {
        $values  = [];
        $display = [];
        foreach ($columns as $key => $column) {
            $values[$key]  = $row[$key] ?? null;
            $display[$key] = $formatter->column($column, $values[$key]);
        }

        return ['values' => $values, 'display' => $display];
    }

    protected function presentTotals(array $sums, array $columns, Formatter $formatter): array
    {
        $values  = ['__count' => (int) ($sums['__count'] ?? 0)];
        $display = [];
        foreach ($columns as $key => $column) {
            if ($column->summable()) {
                $values[$key]  = (float) ($sums[$key] ?? 0);
                $display[$key] = $formatter->column($column, $values[$key]);
            }
        }

        return ['values' => $values, 'display' => $display, 'count' => $values['__count']];
    }

    public static function columnType(string $type, string $name): string
    {
        $type = strtolower($type);
        $base = strtolower(str_contains($name, '.') ? substr($name, strrpos($name, '.') + 1) : $name);

        return match (true) {
            $base === 'status'                                                                                  => Column::STATUS,
            in_array($type, ['integer', 'int', 'bigint', 'count'], true)                                        => Column::INTEGER,
            in_array($type, ['decimal', 'float', 'double', 'number', 'numeric', 'sum', 'avg', 'average'], true) => Column::DECIMAL,
            in_array($type, ['datetime', 'timestamp'], true)                                                    => Column::DATETIME,
            $type === 'date'                                                                                    => Column::DATE,
            in_array($type, ['boolean', 'bool'], true)                                                          => Column::BOOLEAN,
            default                                                                                             => Column::TEXT,
        };
    }

    protected function resolveDateColumn(ReportSchemaRegistry $registry): string
    {
        $table  = $registry->getTable((string) ($this->queryConfig['table']['name'] ?? ''));
        $has    = fn (string $column) => $table && method_exists($table, 'hasColumn') ? $table->hasColumn($column) : $column === 'created_at';
        $wanted = $this->queryConfig['date_column'] ?? null;

        if (is_string($wanted) && in_array($wanted, self::DATE_COLUMNS, true) && $has($wanted)) {
            return $wanted;
        }

        foreach (self::DATE_COLUMNS as $column) {
            if ($has($column)) {
                return $column;
            }
        }

        // Every fleet-ops table has created_at even when the schema does not offer it as a column.
        return 'created_at';
    }
}
