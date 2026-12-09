<?php

namespace Fleetbase\FleetOps\Reporting\Export;

use Fleetbase\FleetOps\Reporting\Definition\Column;

/**
 * CSV: UTF-8 with a byte-order mark so Excel opens Thai text correctly. One header row of Thai column
 * labels, every data row, then the totals row. Numbers are plain (no thousands separators, distances in
 * km, money in baht) so spreadsheets read them as numbers; dates and statuses are written as people
 * read them. Group headers and subtotals are left out: a CSV is for data, the totals row is kept.
 */
class CsvExporter implements Exporter
{
    public const BOM = "\xEF\xBB\xBF";

    public function extension(): string
    {
        return 'csv';
    }

    public function mimeType(): string
    {
        return 'text/csv; charset=UTF-8';
    }

    public function write(ExportDocument $document, string $path): void
    {
        $handle = fopen($path, 'wb');
        fwrite($handle, self::BOM);
        fputcsv($handle, array_map(fn (Column $c) => $c->label($document->context->locale), $document->columns));

        foreach ($document->lines() as $line) {
            if ($line['type'] === 'row') {
                fputcsv($handle, array_map(fn (Column $c) => $this->cell($document, $c, $line['row'][$c->key] ?? null), $document->columns));
            } elseif ($line['type'] === 'total') {
                $cells = [];
                foreach ($document->columns as $index => $column) {
                    $value   = $line['values'][$column->key] ?? null;
                    $cells[] = $value !== null ? $this->number($column, $value) : ($index === 0 ? $line['label'] : '');
                }
                fputcsv($handle, $cells);
            }
        }

        fclose($handle);
    }

    protected function cell(ExportDocument $document, Column $column, mixed $value): string
    {
        if ($column->isNumeric() && $value !== null && $value !== '') {
            return $this->number($column, $value);
        }

        return $document->display($column, $value);
    }

    protected function number(Column $column, mixed $value): string
    {
        $number = $column->exportNumber($value);

        return $number === null ? '' : (is_int($number) ? (string) $number : rtrim(rtrim(number_format($number, max($column->decimals, 2), '.', ''), '0'), '.'));
    }
}
