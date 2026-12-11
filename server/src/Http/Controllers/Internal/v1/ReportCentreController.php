<?php

namespace Fleetbase\FleetOps\Http\Controllers\Internal\v1;

use Fleetbase\FleetOps\Jobs\ExportReportJob;
use Fleetbase\FleetOps\Reporting\Export\ReportExportService;
use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\ReportContextFactory;
use Fleetbase\FleetOps\Reporting\ReportRequest;
use Fleetbase\FleetOps\Reporting\ReportRunner;
use Fleetbase\FleetOps\Reporting\ReportSettings;
use Fleetbase\FleetOps\Reporting\ReportTemplateRegistry;
use Fleetbase\FleetOps\Reporting\ReportText;
use Fleetbase\FleetOps\Reporting\Saved\SavedReportQuery;
use Fleetbase\FleetOps\Reporting\Support\ReportException;
use Fleetbase\FleetOps\Traits\AuthorizesMethods;
use Fleetbase\Http\Controllers\Controller;
use Fleetbase\Models\Report;
use Fleetbase\Support\Auth;
use Fleetbase\Support\Reporting\ReportSchemaRegistry;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

/**
 * The report centre: standard reports (templates in code), saved builder reports run under the same
 * date-range rule, exports (direct or in the background) and personal filter presets.
 *
 * Permissions follow IAM's fleet-ops `report` resource: list/view to see and run reports (execute for
 * builder users), export to export, create to copy a report into the builder, update to change the
 * company's settings.
 */
class ReportCentreController extends Controller
{
    use AuthorizesMethods;

    public const RECENT_EXPORTS = 10;

    public function __construct(protected ReportTemplateRegistry $registry, protected ReportExportService $exports)
    {
        $this->authorizeMethods([
            'catalogue'      => ['list report', 'view report'],
            'definition'     => ['view report', 'execute report'],
            'run'            => ['view report', 'execute report'],
            'runSaved'       => ['view report', 'execute report'],
            'export'         => 'export report',
            'exportSaved'    => 'export report',
            'exportStatus'   => 'export report',
            'recentExports'  => 'export report',
            'copyToBuilder'  => 'create report',
            'settings'       => ['view report', 'execute report'],
            'updateSettings' => 'update report',
            'presets'        => ['view report', 'execute report'],
            'savePreset'     => ['view report', 'execute report'],
            'deletePreset'   => ['view report', 'execute report'],
        ]);
    }

    // ── Catalogue & settings ─────────────────────────────────────────────────

    public function catalogue(Request $request)
    {
        $company = $this->companyUuid();
        $user    = $this->userUuid();
        $saved   = Report::where('company_uuid', $company)
            ->where('created_by_uuid', $user)
            ->whereNull('deleted_at')
            ->orderByDesc('updated_at')
            ->limit(100)
            ->get(['uuid', 'public_id', 'title', 'updated_at']);

        return response()->json([
            'groups'   => $this->registry->catalogue($this->locale($request)),
            'saved'    => $saved->map(fn ($report) => ['id' => $report->public_id ?? $report->uuid, 'uuid' => $report->uuid, 'title' => $report->title])->values(),
            'presets'  => ReportSettings::presets($user, $company),
            'settings' => ReportSettings::forCompany($company),
        ]);
    }

    public function settings()
    {
        return response()->json(ReportSettings::forCompany($this->companyUuid()));
    }

    public function updateSettings(Request $request)
    {
        return response()->json(ReportSettings::save($this->companyUuid(), $request->only(['max_range_years'])));
    }

    // ── Standard reports ─────────────────────────────────────────────────────

    public function definition(Request $request, string $key)
    {
        return $this->guarded(function () use ($request, $key) {
            $locale   = $this->locale($request);
            $template = $this->registry->get($key, $locale);
            $context  = $this->context($request, $locale, optionalRange: true);

            return array_merge((new ReportRunner(DB::connection()))->definition($template, $context), [
                'settings'        => ReportSettings::forCompany($this->companyUuid()),
                'background_rows' => ReportSettings::BACKGROUND_ROWS,
                'pdf_max_rows'    => \Fleetbase\FleetOps\Reporting\Export\PdfExporter::MAX_ROWS,
            ]);
        });
    }

    public function run(Request $request, string $key)
    {
        return $this->guarded(function () use ($request, $key) {
            $locale   = $this->locale($request);
            $template = $this->registry->get($key, $locale);

            return (new ReportRunner(DB::connection()))->run($template, $this->context($request, $locale), ReportRequest::fromArray($request->all()));
        });
    }

    public function export(Request $request, string $key)
    {
        return $this->guarded(function () use ($request, $key) {
            $locale    = $this->locale($request);
            $format    = ReportExportService::normalizeFormat($request->input('format'), $locale);
            $template  = $this->registry->get($key, $locale);
            $context   = $this->context($request, $locale);
            $runner    = new ReportRunner(DB::connection());
            $reportReq = ReportRequest::fromArray($request->all());
            $total     = $runner->total($template, $context, $reportReq);
            $runner->assertWithinCap($template, $context, $total);
            $this->exports->assertFormatFits($format, $total, $locale);

            $this->logExport('template', $key, $template->title($locale), $format, $context, $total);

            if (ReportExportService::shouldQueue($total, $format)) {
                return $this->queue('template', $key, $template->title($locale), $format, $context, $reportReq->toArray(), $total);
            }

            return $this->sendFile($this->exports->writeTemplate($runner, $template, $context, $reportReq, $format));
        });
    }

    /**
     * "ทำสำเนาเพื่อแก้": the user's own builder report starting from this template.
     */
    public function copyToBuilder(Request $request, string $key)
    {
        return $this->guarded(function () use ($request, $key) {
            $locale   = $this->locale($request);
            $template = $this->registry->get($key, $locale);
            $config   = $template->builderConfig();
            if (!$config) {
                throw new ReportException(ReportText::get('error.template_unavailable', [], $locale), 'not_copyable');
            }

            $report = Report::create([
                'company_uuid'    => $this->companyUuid(),
                'created_by_uuid' => $this->userUuid(),
                'title'           => ReportText::get('copy_title', ['title' => $template->title($locale)], $locale),
                'description'     => $template->description($locale),
                'query_config'    => $config,
                'type'            => 'custom',
                'status'          => 'active',
                'meta'            => ['source_template' => $key],
            ]);

            return response()->json(['report' => ['id' => $report->public_id ?? $report->uuid, 'uuid' => $report->uuid, 'title' => $report->title]], 201);
        });
    }

    // ── Saved builder reports ────────────────────────────────────────────────

    public function runSaved(Request $request, string $id)
    {
        return $this->guarded(function () use ($request, $id) {
            $locale    = $this->locale($request);
            $reportReq = ReportRequest::fromArray($request->all());

            return $this->savedQuery($id, $this->context($request, $locale))->page($reportReq->page, $reportReq->perPage);
        });
    }

    public function exportSaved(Request $request, string $id)
    {
        return $this->guarded(function () use ($request, $id) {
            $locale  = $this->locale($request);
            $format  = ReportExportService::normalizeFormat($request->input('format'), $locale);
            $context = $this->context($request, $locale);
            $report  = $this->savedReport($id);
            $query   = new SavedReportQuery(app(ReportSchemaRegistry::class), (array) $report->query_config, $context);
            $total   = $query->total();
            $this->exports->assertFormatFits($format, $total, $locale);

            $this->logExport('saved', $report->uuid, (string) $report->title, $format, $context, $total);

            if (ReportExportService::shouldQueue($total, $format)) {
                return $this->queue('saved', $report->uuid, (string) $report->title, $format, $context, [], $total);
            }

            return $this->sendFile($this->exports->writeSaved(new ReportRunner(DB::connection()), $query, (string) $report->title, (string) ($report->public_id ?? 'report'), $context, $format));
        });
    }

    // ── Background exports ───────────────────────────────────────────────────

    public function exportStatus(string $id)
    {
        $record = $this->ownExport($id);

        return $record ? response()->json(['export' => ReportExportService::present($record)]) : $this->notFound();
    }

    public function recentExports()
    {
        $ids     = Cache::get($this->recentKey(), []);
        $records = array_values(array_filter(array_map(fn ($id) => $this->ownExport($id), is_array($ids) ? $ids : [])));

        return response()->json(['exports' => array_map([ReportExportService::class, 'present'], $records)]);
    }

    /**
     * The signed 7-day link from the bell. Signed, so it works in a new tab without the console's token;
     * the route has the `signed` middleware and sits outside the login group.
     */
    public function downloadSigned(string $id)
    {
        $record = $this->exports->find($id);
        if (!$record || $record['status'] !== 'ready' || now()->greaterThan($record['expires_at'])) {
            return response()->json(['errors' => [ReportText::get('error.export_expired', [], $record['locale'] ?? null)]], 410);
        }

        return Storage::disk($record['disk'])->download($record['file'], $record['name'], ['Content-Type' => $record['mime']]);
    }

    // ── Presets ("บันทึกตัวกรอง") ────────────────────────────────────────────

    public function presets()
    {
        return response()->json(['presets' => ReportSettings::presets($this->userUuid(), $this->companyUuid())]);
    }

    public function savePreset(Request $request)
    {
        $preset = ReportSettings::normalizePreset($request->all());
        if ($preset['name'] === '' || !$this->registry->has($preset['template'])) {
            return response()->json(['errors' => [ReportText::get('error.unknown_template', [], $this->locale($request))]], 422);
        }

        $user    = $this->userUuid();
        $company = $this->companyUuid();
        $all     = \Fleetbase\Models\Setting::lookup(ReportSettings::presetKey($user), []);
        $all     = is_array($all) ? $all : [];
        $mine    = array_filter($all, fn ($p) => ($p['company_uuid'] ?? null) === $company);
        if (count($mine) >= ReportSettings::MAX_PRESETS) {
            array_shift($all);
        }
        $preset = array_merge(['id' => (string) Str::uuid(), 'company_uuid' => $company], $preset);
        $all[]  = $preset;
        ReportSettings::savePresets($user, $all);

        return response()->json(['preset' => $preset], 201);
    }

    public function deletePreset(string $id)
    {
        $user = $this->userUuid();
        $all  = \Fleetbase\Models\Setting::lookup(ReportSettings::presetKey($user), []);
        $all  = array_filter(is_array($all) ? $all : [], fn ($p) => !(($p['id'] ?? null) === $id && ($p['company_uuid'] ?? null) === $this->companyUuid()));
        ReportSettings::savePresets($user, $all);

        return response()->json(['deleted' => true]);
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    protected function sendFile(array $file)
    {
        return response()->download($file['path'], $file['name'], ['Content-Type' => $file['mime']])->deleteFileAfterSend();
    }

    protected function guarded(\Closure $callback)
    {
        try {
            $result = $callback();

            return is_array($result) ? response()->json($result) : $result;
        } catch (ReportException $e) {
            return response()->json(['errors' => [$e->getMessage()], 'code' => $e->errorCode], $e->status);
        }
    }

    protected function context(Request $request, string $locale, bool $optionalRange = false): ReportContext
    {
        $from = $request->input('from');
        $to   = $request->input('to');
        if ($optionalRange && (!$from || !$to)) {
            // The definition (columns, filters) does not depend on the dates; use today.
            $today = now(ReportContextFactory::timezone(data_get(Auth::getCompany(['uuid', 'timezone']), 'timezone')))->format('Y-m-d');
            $from  = $to = $today;
        }

        return ReportContextFactory::make($this->companyUuid(), $from, $to, $locale);
    }

    protected function queue(string $kind, string $key, string $title, string $format, ReportContext $context, array $request, int $total)
    {
        $id      = (string) Str::uuid();
        $expires = now()->addDays(ReportExportService::TTL_DAYS);
        $record  = $this->exports->start([
            'id'           => $id,
            'expires_at'   => $expires->toIso8601String(),
            'url'          => ReportExportService::downloadUrl($id, $expires),
            'kind'         => $kind,
            'key'          => $key,
            'title'        => $title,
            'format'       => $format,
            'company_uuid' => $this->companyUuid(),
            'user_uuid'    => $this->userUuid(),
            'from'         => $context->range->from->format('Y-m-d'),
            'to'           => $context->range->to->format('Y-m-d'),
            'request'      => $request,
            'locale'       => $context->locale,
            'timezone'     => $context->timezone(),
            'rows'         => $total,
        ]);

        $ids = Cache::get($this->recentKey(), []);
        $ids = array_slice(array_values(array_unique(array_merge([$record['id']], is_array($ids) ? $ids : []))), 0, self::RECENT_EXPORTS);
        Cache::put($this->recentKey(), $ids, now()->addDays(ReportExportService::TTL_DAYS));

        ExportReportJob::dispatch($record['id']);

        return response()->json(['export' => ReportExportService::present($record), 'queued' => true], 202);
    }

    protected function logExport(string $kind, string $key, string $title, string $format, ReportContext $context, int $rows): void
    {
        try {
            $activity = activity('report_exported')->withProperties([
                'kind'   => $kind,
                'report' => $key,
                'title'  => $title,
                'format' => $format,
                'from'   => $context->range->from->format('Y-m-d'),
                'to'     => $context->range->to->format('Y-m-d'),
                'rows'   => $rows,
            ]);
            if ($user = Auth::getUserFromSession()) {
                $activity->causedBy($user);
            }
            $activity->log('Report exported');
        } catch (\Throwable $e) {
            report($e);
        }
    }

    protected function savedReport(string $id): Report
    {
        $report = Report::where('company_uuid', $this->companyUuid())
            ->where(fn ($q) => $q->where('uuid', $id)->orWhere('public_id', $id))
            ->first();
        if (!$report) {
            throw new ReportException(ReportText::get('error.unknown_template'), 'not_found', 404);
        }

        return $report;
    }

    protected function savedQuery(string $id, ReportContext $context): SavedReportQuery
    {
        return new SavedReportQuery(app(ReportSchemaRegistry::class), (array) $this->savedReport($id)->query_config, $context);
    }

    protected function ownExport(string $id): ?array
    {
        $record = $this->exports->find($id);

        return $record && $record['company_uuid'] === $this->companyUuid() && $record['user_uuid'] === $this->userUuid() ? $record : null;
    }

    protected function recentKey(): string
    {
        return 'fleet-ops:report-exports:' . $this->companyUuid() . ':' . $this->userUuid();
    }

    protected function notFound()
    {
        return response()->json(['errors' => ['Not found']], 404);
    }

    protected function companyUuid(): string
    {
        return (string) session('company');
    }

    protected function userUuid(): string
    {
        return (string) session('user');
    }

    protected function locale(Request $request): string
    {
        return ReportText::locale($request->header('X-Locale') ?: $request->input('locale'));
    }
}
