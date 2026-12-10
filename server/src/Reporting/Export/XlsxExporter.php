<?php

namespace Fleetbase\FleetOps\Reporting\Export;

use Carbon\CarbonImmutable;
use Fleetbase\FleetOps\Reporting\Definition\Column;

/**
 * A real .xlsx, written as a stream so memory stays flat for any number of rows (PhpSpreadsheet keeps
 * every cell in memory, about 1 KB each, too much for 100,000-row exports under the API's memory limit).
 *
 * Layout: report name, company, date range and exported-at time above the table; a bold header row of
 * Thai labels; the header block is frozen; numbers are real numbers with number formats (km, kg, baht
 * with 2 decimals); dates are real Excel dates shown in Thai (`9 ธ.ค. 2026`); group header rows and
 * subtotals when the report is grouped; a totals row at the end; column widths fit the content.
 */
class XlsxExporter implements Exporter
{
    public const FONT = 'Tahoma';

    /** Number formats (ids from 164 are custom). `[$-41E]` = Thai locale: Thai month abbreviations. */
    protected const NUMBER_FORMATS = [
        'int'      => [164, '#,##0'],
        'dec1'     => [165, '#,##0.0'],
        'dec2'     => [166, '#,##0.00'],
        'date'     => [167, '[$-41E]d mmm yyyy'],
        'datetime' => [168, '[$-41E]d mmm yyyy hh:mm'],
    ];

    /** @var array<string, int> style key → cellXfs index */
    protected array $styles = [];

    /** @var array<int, float> column index → width */
    protected array $widths = [];

    public function extension(): string
    {
        return 'xlsx';
    }

    public function mimeType(): string
    {
        return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    }

    public function write(ExportDocument $document, string $path): void
    {
        $this->styles = [];
        $this->widths = [];
        $columns      = array_values($document->columns);
        $body         = tempnam(sys_get_temp_dir(), 'rpt-sheet');
        $sheet        = tempnam(sys_get_temp_dir(), 'rpt-xlsx');
        $out          = fopen($body, 'wb');
        $rowNumber    = 0;

        try {
            // Header block.
            $lines = $document->headerLines();
            fwrite($out, $this->row(++$rowNumber, [$this->text(0, $lines[0][1], 'title')], 22));
            foreach (array_slice($lines, 1) as [$label, $value]) {
                fwrite($out, $this->row(++$rowNumber, [$this->text(0, $label . ': ' . $value, 'meta', false)]));
            }
            fwrite($out, $this->row(++$rowNumber, []));

            // Column header row.
            $headerRow = ++$rowNumber;
            $cells     = [];
            foreach ($columns as $index => $column) {
                $cells[] = $this->text($index, $column->label($document->context->locale), $column->isNumeric() ? 'header_right' : 'header');
            }
            fwrite($out, $this->row($headerRow, $cells, 20));

            foreach ($document->lines() as $line) {
                $rowNumber++;
                fwrite($out, match ($line['type']) {
                    'row'      => $this->dataRow($rowNumber, $columns, $line['row'], $document),
                    'group'    => $this->groupRow($rowNumber, $columns, $line['label'] . ' · ' . $document->text('export.rows', ['count' => number_format($line['count'])])),
                    'subtotal' => $this->sumRow($rowNumber, $columns, $line['label'], $line['values'], 'subtotal'),
                    'total'    => $this->sumRow($rowNumber, $columns, $line['label'] . ' (' . $document->text('export.rows', ['count' => number_format($line['count'])]) . ')', $line['values'], 'total'),
                });
            }

            fclose($out);
            $out = null;

            $this->writeSheet($sheet, $body, $columns, $headerRow);
            $this->zip($path, $sheet, $this->sheetName($document->title));
        } finally {
            if ($out) {
                fclose($out);
            }
            @unlink($body);
            @unlink($sheet);
        }
    }

    protected function dataRow(int $row, array $columns, array $values, ExportDocument $document): string
    {
        $cells = [];
        foreach ($columns as $index => $column) {
            $value = $values[$column->key] ?? null;
            if ($value === null || $value === '') {
                $cells[] = $column->emptyText !== null ? $this->text($index, $document->display($column, $value)) : '';
                continue;
            }

            $cells[] = match (true) {
                $column->isNumeric()               => $this->number($index, $column, $column->exportNumber($value)),
                $column->type === Column::DATE     => $this->date($index, (string) $value, $document, false),
                $column->type === Column::DATETIME => $this->date($index, (string) $value, $document, true),
                default                            => $this->text($index, $document->display($column, $value)),
            };
        }

        return $this->row($row, $cells);
    }

    protected function groupRow(int $row, array $columns, string $label): string
    {
        $cells = [$this->text(0, $label, 'group', false)];
        for ($i = 1; $i < count($columns); $i++) {
            $cells[] = $this->cell($i, null, 'group');
        }

        return $this->row($row, $cells);
    }

    protected function sumRow(int $row, array $columns, string $label, array $values, string $style): string
    {
        $cells = [];
        foreach ($columns as $index => $column) {
            $value = $values[$column->key] ?? null;
            if ($index === 0 && ($value === null || !$column->isNumeric())) {
                $cells[] = $this->text(0, $label, $style);
            } elseif ($value !== null && $column->isNumeric()) {
                $cells[] = $this->number($index, $column, $column->exportNumber($value), $style);
            } else {
                $cells[] = $this->cell($index, null, $style);
            }
        }

        return $this->row($row, $cells);
    }

    // ── Cells ────────────────────────────────────────────────────────────────

    protected function row(int $row, array $cells, ?int $height = null): string
    {
        $attributes = $height ? ' ht="' . $height . '" customHeight="1"' : '';

        return '<row r="' . $row . '"' . $attributes . '>' . implode('', array_map(fn ($c) => str_replace('{r}', (string) $row, $c), array_filter($cells, fn ($c) => $c !== ''))) . '</row>';
    }

    protected function text(int $column, string $value, string $style = 'text', bool $measure = true): string
    {
        if ($measure) {
            $this->measure($column, $value);
        }

        return '<c r="' . $this->letter($column) . '{r}" t="inlineStr" s="' . $this->style($style) . '"><is><t xml:space="preserve">' . $this->escape($value) . '</t></is></c>';
    }

    protected function number(int $column, Column $definition, int|float|null $value, ?string $style = null): string
    {
        if ($value === null) {
            return $this->cell($column, null, $style ?? 'text');
        }

        $format = match (true) {
            $definition->decimals >= 2  => 'dec2',
            $definition->decimals === 1 => 'dec1',
            default                     => 'int',
        };
        $this->measure($column, number_format((float) $value, $definition->decimals));

        return '<c r="' . $this->letter($column) . '{r}" s="' . $this->style(($style ?? 'num') . ':' . $format) . '"><v>' . $this->numeric($value) . '</v></c>';
    }

    /** A real Excel date: days since 1899-12-30 in the company's local time. */
    protected function date(int $column, string $value, ExportDocument $document, bool $withTime): string
    {
        try {
            $date = $withTime
                ? CarbonImmutable::parse($value, 'UTC')->setTimezone($document->context->timezone())
                : CarbonImmutable::createFromFormat('!Y-m-d', substr($value, 0, 10), 'UTC');
        } catch (\Throwable) {
            return $this->text($column, $value);
        }

        if (!$date) {
            return $this->text($column, $value);
        }

        $serial = 25569 + (gmmktime($date->hour, $date->minute, $date->second, $date->month, $date->day, $date->year) / 86400);
        $this->measure($column, $withTime ? '30 ธ.ค. 2026 23:59' : '30 ธ.ค. 2026');

        return '<c r="' . $this->letter($column) . '{r}" s="' . $this->style('num:' . ($withTime ? 'datetime' : 'date')) . '"><v>' . $this->numeric(round($serial, 6)) . '</v></c>';
    }

    protected function cell(int $column, ?string $value, string $style): string
    {
        return '<c r="' . $this->letter($column) . '{r}" s="' . $this->style($style) . '"/>';
    }

    protected function numeric(int|float $value): string
    {
        return is_int($value) ? (string) $value : rtrim(rtrim(sprintf('%.6F', $value), '0'), '.');
    }

    protected function measure(int $column, string $value): void
    {
        // Thai vowel and tone marks take no width of their own.
        $length                 = mb_strlen(preg_replace('/[\x{0E31}\x{0E34}-\x{0E3A}\x{0E47}-\x{0E4E}]/u', '', $value));
        $this->widths[$column]  = max($this->widths[$column] ?? 8, min(60, $length * 1.15 + 3));
    }

    protected function letter(int $index): string
    {
        $letters = '';
        for ($index++; $index > 0; $index = intdiv($index - 1, 26)) {
            $letters = chr(65 + ($index - 1) % 26) . $letters;
        }

        return $letters;
    }

    protected function escape(string $value): string
    {
        // Drop control characters XML 1.0 does not allow.
        $value = preg_replace('/[^\x{9}\x{A}\x{D}\x{20}-\x{D7FF}\x{E000}-\x{FFFD}]/u', '', $value) ?? '';

        return htmlspecialchars($value, ENT_XML1 | ENT_QUOTES, 'UTF-8');
    }

    // ── Styles ───────────────────────────────────────────────────────────────

    /**
     * Style key: `text`, `title`, `meta`, `header`, `header_right`, `group`, `subtotal`, `total`, or
     * `<base>:<number format>` for numbers (`num:int`, `total:dec2`...).
     */
    protected function style(string $key): int
    {
        if (!isset($this->styles[$key])) {
            $this->styles[$key] = count($this->styles) + 1; // 0 is the default style
        }

        return $this->styles[$key];
    }

    protected function stylesXml(): string
    {
        $numFmts = '';
        foreach (self::NUMBER_FORMATS as [$id, $code]) {
            $numFmts .= '<numFmt numFmtId="' . $id . '" formatCode="' . $this->escape($code) . '"/>';
        }

        // fonts: 0 normal, 1 bold, 2 title
        $fonts = '<font><sz val="11"/><name val="' . self::FONT . '"/></font>'
            . '<font><b/><sz val="11"/><name val="' . self::FONT . '"/></font>'
            . '<font><b/><sz val="14"/><name val="' . self::FONT . '"/></font>'
            . '<font><sz val="10"/><color rgb="FF475569"/><name val="' . self::FONT . '"/></font>';
        // fills: 0 none, 1 gray125 (required), 2 header, 3 group, 4 total
        $fills = '<fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
            . '<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>'
            . '<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>'
            . '<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill>';
        // borders: 0 none, 1 bottom, 2 top
        $borders = '<border><left/><right/><top/><bottom/><diagonal/></border>'
            . '<border><left/><right/><top/><bottom style="thin"><color rgb="FF94A3B8"/></bottom><diagonal/></border>'
            . '<border><left/><right/><top style="thin"><color rgb="FF94A3B8"/></top><bottom/><diagonal/></border>';

        $xfs = '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>';
        foreach ($this->styles as $key => $index) {
            [$base, $format]                = array_pad(explode(':', $key, 2), 2, null);
            $numFmt                         = $format ? self::NUMBER_FORMATS[$format][0] : 0;
            [$font, $fill, $border, $align] = match ($base) {
                'title'        => [2, 0, 0, null],
                'meta'         => [3, 0, 0, null],
                'header'       => [1, 2, 1, null],
                'header_right' => [1, 2, 1, 'right'],
                'group'        => [1, 3, 0, null],
                'subtotal'     => [1, 3, 0, $format ? 'right' : null],
                'total'        => [1, 4, 2, $format ? 'right' : null],
                default        => [0, 0, 0, $format && !in_array($format, ['date', 'datetime'], true) ? 'right' : null],
            };
            $xfs .= '<xf numFmtId="' . $numFmt . '" fontId="' . $font . '" fillId="' . $fill . '" borderId="' . $border . '" xfId="0"'
                . ($numFmt ? ' applyNumberFormat="1"' : '') . ($font ? ' applyFont="1"' : '') . ($fill ? ' applyFill="1"' : '') . ($border ? ' applyBorder="1"' : '')
                . ($align ? ' applyAlignment="1"><alignment horizontal="' . $align . '" vertical="center"/></xf>' : ' applyAlignment="1"><alignment vertical="center"/></xf>');
        }

        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            . '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            . '<numFmts count="' . count(self::NUMBER_FORMATS) . '">' . $numFmts . '</numFmts>'
            . '<fonts count="4">' . $fonts . '</fonts>'
            . '<fills count="5">' . $fills . '</fills>'
            . '<borders count="3">' . $borders . '</borders>'
            . '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
            . '<cellXfs count="' . (count($this->styles) + 1) . '">' . $xfs . '</cellXfs>'
            . '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
            . '</styleSheet>';
    }

    // ── Package ──────────────────────────────────────────────────────────────

    protected function writeSheet(string $sheet, string $body, array $columns, int $headerRow): void
    {
        $out  = fopen($sheet, 'wb');
        $cols = '';
        foreach (array_keys($columns) as $index) {
            $cols .= '<col min="' . ($index + 1) . '" max="' . ($index + 1) . '" width="' . round($this->widths[$index] ?? 12, 1) . '" customWidth="1"/>';
        }

        fwrite($out, '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            . '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            . '<sheetViews><sheetView workbookViewId="0"><pane ySplit="' . $headerRow . '" topLeftCell="A' . ($headerRow + 1) . '" activePane="bottomLeft" state="frozen"/>'
            . '<selection pane="bottomLeft" activeCell="A' . ($headerRow + 1) . '" sqref="A' . ($headerRow + 1) . '"/></sheetView></sheetViews>'
            . '<sheetFormatPr defaultRowHeight="16"/>'
            . ($cols !== '' ? '<cols>' . $cols . '</cols>' : '')
            . '<sheetData>');

        $in = fopen($body, 'rb');
        stream_copy_to_stream($in, $out);
        fclose($in);

        fwrite($out, '</sheetData><pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/></worksheet>');
        fclose($out);
    }

    protected function zip(string $path, string $sheet, string $sheetName): void
    {
        $zip = new \ZipArchive();
        if ($zip->open($path, \ZipArchive::CREATE | \ZipArchive::OVERWRITE) !== true) {
            throw new \RuntimeException('Cannot create the export file.');
        }

        $zip->addFromString('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            . '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            . '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            . '<Default Extension="xml" ContentType="application/xml"/>'
            . '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            . '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            . '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
            . '</Types>');
        $zip->addFromString('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            . '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            . '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
            . '</Relationships>');
        $zip->addFromString('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            . '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            . '<sheets><sheet name="' . $this->escape($sheetName) . '" sheetId="1" r:id="rId1"/></sheets>'
            . '</workbook>');
        $zip->addFromString('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            . '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            . '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
            . '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
            . '</Relationships>');
        $zip->addFromString('xl/styles.xml', $this->stylesXml());
        $zip->addFile($sheet, 'xl/worksheets/sheet1.xml');

        if (!$zip->close()) {
            throw new \RuntimeException('Cannot write the export file.');
        }
    }

    /** Excel sheet names: at most 31 characters, none of []:*?/\ . */
    protected function sheetName(string $title): string
    {
        $name = trim(preg_replace('/[\[\]:*?\/\\\\]/u', ' ', $title));

        return mb_substr($name !== '' ? $name : 'Report', 0, 31);
    }
}
