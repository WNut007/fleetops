<?php

namespace Fleetbase\FleetOps\Reporting\Export;

use Dompdf\Dompdf;
use Dompdf\Options;
use Fleetbase\FleetOps\Reporting\Definition\Column;
use Fleetbase\FleetOps\Reporting\ReportText;
use Fleetbase\FleetOps\Reporting\Support\ReportException;

/**
 * PDF: A4 landscape, a header with report name, company, date range and exported-at on every page, a
 * repeated table header, group rows and subtotals, the totals row, and "หน้า n / N" in the footer.
 *
 * The Thai font is embedded: Anuphan (OFL, bundled in `server/resources/fonts` from google/fonts),
 * otherwise the Sarabun (OFL) the API image ships. dompdf lays out the whole document in memory, so a
 * PDF holds at most MAX_ROWS rows; larger reports go to Excel.
 */
class PdfExporter implements Exporter
{
    public const MAX_ROWS = 5000;

    public const FAMILY = 'reportthai';

    /**
     * Rows laid out at a time. dompdf keeps every cell of a document in memory (about 0.6 MB per row), so a long
     * report is laid out as several documents drawn onto one canvas. A block ends at the first group boundary after
     * BLOCK_ROWS, at the latest at BLOCK_MAX, because every block starts on a new page.
     */
    public const BLOCK_ROWS = 150;
    public const BLOCK_MAX  = 300;

    /**
     * [regular, bold] TTF candidates, first existing pair wins: the static Anuphan Regular / Bold cut from
     * the official variable font (fontTools instancer), then that variable font itself (dompdf draws its default
     * instance only, so bold text would be Regular), then Sarabun.
     */
    public static function fontCandidates(): array
    {
        $bundled = dirname(__DIR__, 3) . '/resources/fonts';

        return [
            [$bundled . '/Anuphan-Regular.ttf', $bundled . '/Anuphan-Bold.ttf'],
            [$bundled . '/Anuphan[wght].ttf', $bundled . '/Anuphan[wght].ttf'],
            ['/usr/share/fonts/truetype/thai/Sarabun-Regular.ttf', '/usr/share/fonts/truetype/thai/Sarabun-Bold.ttf'],
        ];
    }

    public static function font(): ?array
    {
        foreach (static::fontCandidates() as $pair) {
            if (is_file($pair[0]) && is_file($pair[1])) {
                return $pair;
            }
        }

        return null;
    }

    public function extension(): string
    {
        return 'pdf';
    }

    public function mimeType(): string
    {
        return 'application/pdf';
    }

    public function assertFits(int $total, ?string $locale = null): void
    {
        if ($total > static::MAX_ROWS) {
            throw new ReportException(ReportText::get('error.pdf_row_cap', ['count' => number_format($total), 'cap' => number_format(static::MAX_ROWS)], $locale), 'pdf_row_cap');
        }
    }

    public function write(ExportDocument $document, string $path): void
    {
        $this->assertFits($document->total, $document->context->locale);

        $fontCache = sys_get_temp_dir() . '/report-pdf-fonts';
        if (!is_dir($fontCache)) {
            @mkdir($fontCache, 0775, true);
        }
        $font = static::font();

        $options = new Options();
        $options->setIsRemoteEnabled(false);
        $options->setIsPhpEnabled(false);
        $options->setFontDir($fontCache);
        $options->setFontCache($fontCache);
        $options->setDefaultFont($font ? self::FAMILY : 'DejaVu Sans');
        $options->setDefaultPaperSize('a4');
        $options->setDefaultPaperOrientation('landscape');
        $options->setChroot(array_values(array_unique(array_filter([$fontCache, $font ? dirname($font[0]) : null, $font ? dirname($font[1]) : null]))));

        $canvas = null;
        $dompdf = null;
        $lines  = $this->bodyLines($document);
        $widths = $this->columnWidths($document, $lines);
        foreach ($this->blocks($lines) as $block) {
            $dompdf = new Dompdf($options);
            if ($font) {
                $metrics = $dompdf->getFontMetrics();
                $metrics->registerFont(['family' => self::FAMILY, 'weight' => 'normal', 'style' => 'normal'], $font[0]);
                $metrics->registerFont(['family' => self::FAMILY, 'weight' => 'bold', 'style' => 'normal'], $font[1]);
            }

            $dompdf->loadHtml($this->page($document, $block, $widths), 'UTF-8');
            $dompdf->setPaper('a4', 'landscape');
            if ($canvas !== null) {
                $canvas->new_page();
                $dompdf->setCanvas($canvas);
                $dompdf->getFontMetrics()->setCanvas($canvas);
            }
            $dompdf->render();
            $canvas = $dompdf->getCanvas();
            gc_collect_cycles();
        }

        $pageFont  = $dompdf->getFontMetrics()->getFont($font ? self::FAMILY : 'DejaVu Sans');
        $pageLabel = ReportText::get('export.page', ['page' => '{PAGE_NUM}', 'pages' => '{PAGE_COUNT}'], $document->context->locale);
        $canvas->page_text($canvas->get_width() - 110, $canvas->get_height() - 28, $pageLabel, $pageFont, 8, [0.28, 0.33, 0.41]);
        $canvas->page_text(28, $canvas->get_height() - 28, $document->title . ' · ' . $document->formatter->range($document->context->range), $pageFont, 8, [0.28, 0.33, 0.41]);

        file_put_contents($path, $dompdf->output());
    }

    /** The whole report as one HTML document. */
    public function html(ExportDocument $document): string
    {
        $lines = $this->bodyLines($document);

        return $this->page($document, $lines, $this->columnWidths($document, $lines));
    }

    /**
     * The table body as cells of display text: [['type' => row|group|subtotal|total, 'cells' => string[]], ...].
     */
    protected function bodyLines(ExportDocument $document): array
    {
        $columns = array_values($document->columns);
        $lines   = [];
        foreach ($document->lines() as $line) {
            $cells = [];
            switch ($line['type']) {
                case 'row':
                    foreach ($columns as $column) {
                        $cells[] = (string) $document->display($column, $line['row'][$column->key] ?? null);
                    }
                    break;
                case 'group':
                    $cells[] = $line['label'] . ' · ' . $document->text('export.rows', ['count' => number_format($line['count'])]);
                    break;
                case 'subtotal':
                case 'total':
                    $label = $line['type'] === 'total' ? $line['label'] . ' (' . $document->text('export.rows', ['count' => number_format($line['count'])]) . ')' : $line['label'];
                    foreach ($columns as $index => $column) {
                        $cells[] = (string) ($line['display'][$column->key] ?? ($index === 0 ? $label : ''));
                    }
                    break;
                default:
                    continue 2;
            }
            $lines[] = ['type' => $line['type'], 'cells' => $cells];
        }

        return $lines;
    }

    /** @return array<int, array> the lines split into blocks, never empty */
    protected function blocks(array $lines): array
    {
        $blocks = [];
        $block  = [];
        foreach ($lines as $line) {
            $full = count($block) >= self::BLOCK_MAX && $line['type'] === 'row';
            if ($full || (count($block) >= self::BLOCK_ROWS && $line['type'] === 'group')) {
                $blocks[] = $block;
                $block    = [];
            }
            $block[] = $line;
        }
        $blocks[] = $block;

        return $blocks;
    }

    /**
     * Column widths in percent from the longest text of each column (between 5 and 26 characters), so that every
     * block has the same columns.
     *
     * @return float[]
     */
    protected function columnWidths(ExportDocument $document, array $lines): array
    {
        // Thai vowels and tone marks above / below a letter take no width; capitals and digits are wider than the rest.
        $length = fn (string $text) => (int) ceil(mb_strlen(preg_replace('/\p{Mn}/u', '', $text) ?? $text) + 0.3 * preg_match_all('/[A-Z0-9]/', $text));
        $widest = array_map(fn (Column $c) => $length($c->label($document->context->locale)), array_values($document->columns));
        foreach ($lines as $line) {
            if ($line['type'] === 'group') {
                continue;
            }
            foreach ($line['cells'] as $index => $text) {
                // The label of a total row may wrap.
                if ($line['type'] === 'row' || $index > 0) {
                    $widest[$index] = max($widest[$index], $length($text));
                }
            }
        }
        $widest = array_map(fn ($chars) => max(5, min(26, $chars)) + 4, $widest);
        $sum    = array_sum($widest) ?: 1;

        return array_map(fn ($chars) => round($chars / $sum * 100, 2), $widest);
    }

    protected function page(ExportDocument $document, array $lines, array $widths): string
    {
        $columns = array_values($document->columns);
        $locale  = $document->context->locale;
        $e       = fn ($value) => htmlspecialchars((string) $value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $align   = fn (Column $c) => $c->isNumeric() ? ' class="num"' : '';

        $meta = '';
        foreach (array_slice($document->headerLines(), 1) as [$label, $value]) {
            $meta .= ($meta === '' ? '' : ' &nbsp;·&nbsp; ') . $e($label) . ': <b>' . $e($value) . '</b>';
        }

        $head = '';
        foreach ($columns as $index => $column) {
            $head .= '<th' . $align($column) . ' style="width: ' . ($widths[$index] ?? 5) . '%">' . $e($column->label($locale)) . '</th>';
        }

        $body = '';
        foreach ($lines as $line) {
            if ($line['type'] === 'group') {
                $body .= '<tr class="group"><td colspan="' . count($columns) . '">' . $e($line['cells'][0]) . '</td></tr>';
                continue;
            }
            $body .= $line['type'] === 'row' ? '<tr>' : '<tr class="' . $line['type'] . '">';
            foreach ($columns as $index => $column) {
                $body .= '<td' . $align($column) . '>' . $e($line['cells'][$index] ?? '') . '</td>';
            }
            $body .= '</tr>';
        }

        $family = static::font() ? self::FAMILY : 'DejaVu Sans';

        return '<!DOCTYPE html><html lang="' . $e($locale) . '"><head><meta charset="UTF-8"><style>'
            . '@page { margin: 26mm 10mm 16mm 10mm; }'
            . 'body { font-family: "' . $family . '"; font-size: 9pt; color: #0f172a; }'
            . 'header { position: fixed; top: -20mm; left: 0; right: 0; height: 16mm; border-bottom: 0.6pt solid #94a3b8; }'
            . 'header h1 { font-size: 14pt; margin: 0 0 1.5mm 0; }'
            . 'header .meta { color: #475569; font-size: 8.5pt; }'
            . 'table { width: 100%; border-collapse: collapse; table-layout: fixed; }'
            . 'th { background: #f1f5f9; text-align: left; font-weight: bold; padding: 1.6mm 1.4mm; border-bottom: 0.6pt solid #94a3b8; }'
            . 'td { padding: 1.2mm 1.4mm; border-bottom: 0.3pt solid #e2e8f0; vertical-align: top; overflow-wrap: anywhere; }'
            . '.num { text-align: right; }'
            . 'tr.group td { background: #f8fafc; font-weight: bold; }'
            . 'tr.subtotal td { background: #f8fafc; font-weight: bold; }'
            . 'tr.total td { background: #e2e8f0; font-weight: bold; border-top: 0.6pt solid #94a3b8; }'
            . '</style></head><body>'
            . '<header><h1>' . $e($document->title) . '</h1><div class="meta">' . $meta . '</div></header>'
            . '<table><thead><tr>' . $head . '</tr></thead><tbody>' . $body . '</tbody></table>'
            . '</body></html>';
    }
}
