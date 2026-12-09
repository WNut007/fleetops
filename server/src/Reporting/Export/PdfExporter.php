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
     * [regular, bold] TTF candidates, first existing pair wins: static Anuphan instances if added later, then the
     * official variable Anuphan from google/fonts (dompdf draws its default instance, Regular 400; it cannot pick
     * the Bold weight from it, so bold text uses Regular until a static Bold is bundled), then Sarabun.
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

        $dompdf = new Dompdf($options);
        if ($font) {
            $metrics = $dompdf->getFontMetrics();
            $metrics->registerFont(['family' => self::FAMILY, 'weight' => 'normal', 'style' => 'normal'], $font[0]);
            $metrics->registerFont(['family' => self::FAMILY, 'weight' => 'bold', 'style' => 'normal'], $font[1]);
        }

        $dompdf->loadHtml($this->html($document), 'UTF-8');
        $dompdf->setPaper('a4', 'landscape');
        $dompdf->render();

        $canvas    = $dompdf->getCanvas();
        $pageFont  = $dompdf->getFontMetrics()->getFont($font ? self::FAMILY : 'DejaVu Sans');
        $pageLabel = ReportText::get('export.page', ['page' => '{PAGE_NUM}', 'pages' => '{PAGE_COUNT}'], $document->context->locale);
        $canvas->page_text($canvas->get_width() - 110, $canvas->get_height() - 28, $pageLabel, $pageFont, 8, [0.28, 0.33, 0.41]);
        $canvas->page_text(28, $canvas->get_height() - 28, $document->title . ' · ' . $document->formatter->range($document->context->range), $pageFont, 8, [0.28, 0.33, 0.41]);

        file_put_contents($path, $dompdf->output());
    }

    public function html(ExportDocument $document): string
    {
        $columns = array_values($document->columns);
        $locale  = $document->context->locale;
        $e       = fn ($value) => htmlspecialchars((string) $value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
        $align   = fn (Column $c) => $c->isNumeric() ? ' class="num"' : '';
        $span    = count($columns);

        $meta = '';
        foreach (array_slice($document->headerLines(), 1) as [$label, $value]) {
            $meta .= '<span>' . $e($label) . ': <b>' . $e($value) . '</b></span>';
        }

        $head = '';
        foreach ($columns as $column) {
            $head .= '<th' . $align($column) . '>' . $e($column->label($locale)) . '</th>';
        }

        $body = '';
        foreach ($document->lines() as $line) {
            switch ($line['type']) {
                case 'row':
                    $body .= '<tr>';
                    foreach ($columns as $column) {
                        $body .= '<td' . $align($column) . '>' . $e($document->display($column, $line['row'][$column->key] ?? null)) . '</td>';
                    }
                    $body .= '</tr>';
                    break;
                case 'group':
                    $body .= '<tr class="group"><td colspan="' . $span . '">' . $e($line['label']) . ' · ' . $e($document->text('export.rows', ['count' => number_format($line['count'])])) . '</td></tr>';
                    break;
                case 'subtotal':
                case 'total':
                    $label = $line['type'] === 'total' ? $line['label'] . ' (' . $document->text('export.rows', ['count' => number_format($line['count'])]) . ')' : $line['label'];
                    $body .= '<tr class="' . $line['type'] . '">';
                    foreach ($columns as $index => $column) {
                        $text = $line['display'][$column->key] ?? null;
                        if ($index === 0 && $text === null) {
                            $text = $label;
                        }
                        $body .= '<td' . $align($column) . '>' . $e($text ?? '') . '</td>';
                    }
                    $body .= '</tr>';
                    break;
            }
        }

        $family = static::font() ? self::FAMILY : 'DejaVu Sans';

        return '<!DOCTYPE html><html lang="' . $e($locale) . '"><head><meta charset="UTF-8"><style>'
            . '@page { margin: 26mm 10mm 16mm 10mm; }'
            . 'body { font-family: "' . $family . '"; font-size: 9pt; color: #0f172a; }'
            . 'header { position: fixed; top: -20mm; left: 0; right: 0; height: 16mm; border-bottom: 0.6pt solid #94a3b8; }'
            . 'header h1 { font-size: 14pt; margin: 0 0 1.5mm 0; }'
            . 'header .meta span { margin-right: 6mm; color: #475569; font-size: 8.5pt; }'
            . 'table { width: 100%; border-collapse: collapse; }'
            . 'th { background: #f1f5f9; text-align: left; font-weight: bold; padding: 1.6mm 1.4mm; border-bottom: 0.6pt solid #94a3b8; }'
            . 'td { padding: 1.2mm 1.4mm; border-bottom: 0.3pt solid #e2e8f0; vertical-align: top; }'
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
