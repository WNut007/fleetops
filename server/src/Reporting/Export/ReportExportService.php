<?php

namespace Fleetbase\FleetOps\Reporting\Export;

use Carbon\CarbonImmutable;
use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\ReportRequest;
use Fleetbase\FleetOps\Reporting\ReportRunner;
use Fleetbase\FleetOps\Reporting\ReportSettings;
use Fleetbase\FleetOps\Reporting\ReportText;
use Fleetbase\FleetOps\Reporting\Saved\SavedReportQuery;
use Fleetbase\FleetOps\Reporting\Support\Formatter;
use Fleetbase\FleetOps\Reporting\Support\ReportException;
use Fleetbase\FleetOps\Reporting\Templates\ReportTemplate;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\URL;
use Illuminate\Support\Str;

/**
 * Writes export files and keeps track of background exports.
 *
 * Export records live in the cache for 7 days (no table: no migration); the file is on the default
 * filesystem disk under `report-exports/{company}/`, and the download link is a signed URL valid
 * 7 days.
 */
class ReportExportService
{
    public const FORMATS   = ['xlsx' => XlsxExporter::class, 'excel' => XlsxExporter::class, 'csv' => CsvExporter::class, 'pdf' => PdfExporter::class];
    public const TTL_DAYS  = 7;
    public const DIRECTORY = 'report-exports';

    public static function normalizeFormat(?string $format, ?string $locale = null): string
    {
        $format = strtolower(trim((string) $format));
        if (!isset(self::FORMATS[$format])) {
            throw new ReportException(ReportText::get('error.unknown_format', [], $locale), 'unknown_format');
        }

        return $format === 'excel' ? 'xlsx' : $format;
    }

    public static function exporter(string $format): Exporter
    {
        $class = self::FORMATS[static::normalizeFormat($format)];

        return new $class();
    }

    /** Refuse a format that cannot hold the report (PDF row cap) before anything is written or queued. */
    public function assertFormatFits(string $format, int $total, ?string $locale = null): void
    {
        $exporter = static::exporter($format);
        if ($exporter instanceof PdfExporter) {
            $exporter->assertFits($total, $locale);
        }
    }

    /** Over this many rows an export runs as a background job; PDF much earlier, it takes about 1 s per 100 rows. */
    public static function shouldQueue(int $total, string $format = 'xlsx'): bool
    {
        return $total > ($format === 'pdf' ? ReportSettings::BACKGROUND_PDF_ROWS : ReportSettings::BACKGROUND_ROWS);
    }

    /**
     * Write a standard report to a local temporary file.
     *
     * @return array{path: string, name: string, mime: string, rows: int}
     */
    public function writeTemplate(ReportRunner $runner, ReportTemplate $template, ReportContext $context, ReportRequest $request, string $format): array
    {
        $exporter = static::exporter($format);
        $export   = $runner->export($template, $context, $request);
        $this->assertFormatFits($format, $export['total'], $context->locale);

        return $this->write($exporter, ExportDocument::fromExport($template->title($context->locale), $context, $export, $runner), $template->key());
    }

    /**
     * Write a saved builder report to a local temporary file.
     */
    public function writeSaved(ReportRunner $runner, SavedReportQuery $query, string $title, string $slug, ReportContext $context, string $format): array
    {
        $exporter = static::exporter($format);
        $export   = $query->exportRows();
        $this->assertFormatFits($format, $export['total'], $context->locale);

        return $this->write($exporter, ExportDocument::fromExport($title, $context, $export, $runner), $slug);
    }

    protected function write(Exporter $exporter, ExportDocument $document, string $stem): array
    {
        $path = tempnam(sys_get_temp_dir(), 'report-export');
        $exporter->write($document, $path);

        return [
            'path' => $path,
            'name' => $document->fileStem(Str::slug($stem) ?: 'report') . '.' . $exporter->extension(),
            'mime' => $exporter->mimeType(),
            'rows' => $document->total,
        ];
    }

    // ── Background exports ───────────────────────────────────────────────────

    public static function cacheKey(string $id): string
    {
        return 'fleet-ops:report-export:' . $id;
    }

    /**
     * The disk for export files: the default one, but never the web-public folder (a file there can be opened
     * without the signed link and after it expired).
     */
    public static function disk(): string
    {
        $disk = (string) config('filesystems.default');

        return $disk === 'public' ? 'local' : $disk;
    }

    /** A new pending export record. */
    public function start(array $attributes): array
    {
        $record = array_merge(['id' => (string) Str::uuid()], $attributes, [
            'status'     => 'pending',
            'created_at' => CarbonImmutable::now('UTC')->toIso8601String(),
        ]);
        $this->put($record);

        return $record;
    }

    public function find(string $id): ?array
    {
        $record = Cache::get(static::cacheKey($id));

        return is_array($record) ? $record : null;
    }

    public function put(array $record): void
    {
        Cache::put(static::cacheKey($record['id']), $record, now()->addDays(self::TTL_DAYS));
    }

    /**
     * Move a written file to the disk and mark the export ready, with its signed download link.
     */
    public function complete(array $record, array $file): array
    {
        $disk    = static::disk();
        $stored  = self::DIRECTORY . '/' . $record['company_uuid'] . '/' . $record['id'] . '.' . pathinfo($file['name'], PATHINFO_EXTENSION);
        $stream  = fopen($file['path'], 'rb');
        Storage::disk($disk)->put($stored, $stream);
        if (is_resource($stream)) {
            fclose($stream);
        }
        @unlink($file['path']);

        // The link made by the web request uses the address the user is on; a queue worker only knows APP_URL.
        $expires = isset($record['expires_at']) ? CarbonImmutable::parse($record['expires_at']) : CarbonImmutable::now('UTC')->addDays(self::TTL_DAYS);
        $record  = array_merge($record, [
            'status'        => 'ready',
            'disk'          => $disk,
            'file'          => $stored,
            'name'          => $file['name'],
            'mime'          => $file['mime'],
            'rows'          => $file['rows'],
            'expires_at'    => $expires->toIso8601String(),
            'expires_label' => (new Formatter($record['timezone'] ?? 'Asia/Bangkok', $record['locale'] ?? 'th'))->now($expires),
            'url'           => $record['url'] ?? static::downloadUrl($record['id'], $expires),
        ]);
        $this->put($record);

        return $record;
    }

    public function fail(array $record, string $message): array
    {
        $record = array_merge($record, ['status' => 'failed', 'error' => $message]);
        $this->put($record);

        return $record;
    }

    public static function downloadUrl(string $id, \DateTimeInterface $expires): string
    {
        return URL::temporarySignedRoute('fleet-ops.report-centre.download', $expires, ['id' => $id]);
    }

    /** The record as the console sees it (no disk paths). */
    public static function present(array $record): array
    {
        $keys = ['id', 'status', 'title', 'format', 'name', 'rows', 'expires_at', 'error', 'created_at'];
        if (($record['status'] ?? null) === 'ready') {
            $keys[] = 'url';
        }

        return array_intersect_key($record, array_flip($keys));
    }
}
