<?php

namespace Fleetbase\FleetOps\Reporting\Export;

use Fleetbase\FleetOps\Reporting\Definition\Column;
use Fleetbase\FleetOps\Reporting\Definition\Grouping;
use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\ReportRunner;
use Fleetbase\FleetOps\Reporting\ReportText;
use Fleetbase\FleetOps\Reporting\Support\Formatter;

/**
 * Everything an exporter writes: the sheet header (report, company, date range, exported-at), the
 * columns, and every row of the range in order, with a group header before and a subtotal after each
 * group, then the totals row. Exporters only decide how each line looks.
 */
class ExportDocument
{
    public readonly Formatter $formatter;

    /** @var array<string, array> group subtotals keyed by group value */
    protected array $groupIndex = [];

    /**
     * @param Column[]  $columns
     * @param \Iterator $rows    raw rows in order (keys = column keys, plus __group)
     * @param array     $groups  subtotals of every group (ReportRunner::export())
     * @param array     $totals  sums over all rows
     */
    public function __construct(
        public readonly string $title,
        public readonly ReportContext $context,
        public readonly array $columns,
        protected iterable $rows,
        public readonly array $groups,
        public readonly array $totals,
        public readonly ?Grouping $grouping,
        public readonly int $total,
        protected ReportRunner $runner,
    ) {
        $this->formatter = new Formatter($context->timezone(), $context->locale);
        foreach ($groups as $group) {
            $this->groupIndex[$this->groupKey($group['value'])] = $group;
        }
    }

    public static function fromExport(string $title, ReportContext $context, array $export, ReportRunner $runner): self
    {
        return new self($title, $context, $export['columns'], $export['rows'], $export['groups'], $export['totals'], $export['grouping'], $export['total'], $runner);
    }

    public function text(string $key, array $replace = []): string
    {
        return ReportText::get($key, $replace, $this->context->locale);
    }

    /** Header lines above the table: [label, value]. */
    public function headerLines(): array
    {
        return [
            [$this->text('export.report'), $this->title],
            [$this->text('export.company'), (string) ($this->context->companyName ?? '')],
            [$this->text('export.date_range'), $this->formatter->range($this->context->range)],
            [$this->text('export.exported_at'), $this->formatter->now($this->context->now)],
        ];
    }

    /**
     * The table body as typed lines:
     *   ['type' => 'group',    'label' => '8 ธ.ค. 2026', 'count' => 3]
     *   ['type' => 'row',      'row' => [...raw values]]
     *   ['type' => 'subtotal', 'label' => 'รวม 8 ธ.ค. 2026', 'count' => 3, 'values' => [...], 'display' => [...]]
     *   ['type' => 'total',    'label' => 'รวม', 'count' => N, 'values' => [...], 'display' => [...]]
     */
    public function lines(): \Generator
    {
        $current = null;
        $started = false;

        foreach ($this->rows as $row) {
            if ($this->grouping) {
                $key = $this->groupKey($row['__group'] ?? null);
                if (!$started || $key !== $current) {
                    if ($started) {
                        yield $this->subtotalLine($current);
                    }
                    $current = $key;
                    $started = true;
                    $group   = $this->groupIndex[$key] ?? ['label' => (string) ($row['__group'] ?? ''), 'count' => 0];
                    yield ['type' => 'group', 'label' => $group['label'], 'count' => $group['count']];
                }
            }

            yield ['type' => 'row', 'row' => $row];
        }

        if ($this->grouping && $started) {
            yield $this->subtotalLine($current);
        }

        $totals = $this->runner->presentTotals($this->totals, $this->columns, $this->formatter, $this->context);

        yield ['type' => 'total', 'label' => $this->text('export.total'), 'count' => $totals['count'], 'values' => $totals['values'], 'display' => $totals['display']];
    }

    /** Display text of a raw row value. */
    public function display(Column $column, mixed $value): string
    {
        return $this->formatter->column($column, $value);
    }

    /** A short ASCII file name: report key + range, e.g. `daily-shipment_2026-12-01_2026-12-09`. */
    public function fileStem(string $key): string
    {
        return $key . '_' . $this->context->range->from->format('Y-m-d') . '_' . $this->context->range->to->format('Y-m-d');
    }

    protected function subtotalLine(?string $key): array
    {
        $group = $this->groupIndex[$key] ?? null;

        return [
            'type'    => 'subtotal',
            'label'   => $this->text('export.subtotal', ['group' => $group['label'] ?? '']),
            'count'   => $group['count'] ?? 0,
            'values'  => $group['totals']['values'] ?? [],
            'display' => $group['totals']['display'] ?? [],
        ];
    }

    protected function groupKey(mixed $value): string
    {
        return $value === null ? "\0null" : (string) $value;
    }
}
