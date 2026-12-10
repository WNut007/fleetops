<?php

namespace Fleetbase\FleetOps\Jobs;

use Fleetbase\FleetOps\Notifications\ReportExportReady;
use Fleetbase\FleetOps\Reporting\Export\ReportExportService;
use Fleetbase\FleetOps\Reporting\ReportContextFactory;
use Fleetbase\FleetOps\Reporting\ReportRequest;
use Fleetbase\FleetOps\Reporting\ReportRunner;
use Fleetbase\FleetOps\Reporting\ReportTemplateRegistry;
use Fleetbase\FleetOps\Reporting\ReportText;
use Fleetbase\FleetOps\Reporting\Saved\SavedReportQuery;
use Fleetbase\FleetOps\Reporting\Support\ReportException;
use Fleetbase\Models\Report;
use Fleetbase\Models\User;
use Fleetbase\Support\Reporting\ReportSchemaRegistry;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Support\Facades\DB;

/**
 * A large report export (over ReportSettings::BACKGROUND_ROWS rows): writes the file, stores it, and
 * tells the user through the bell with a 7-day download link. The export record was created by the
 * controller; this job only fills it in.
 */
class ExportReportJob implements ShouldQueue
{
    use Dispatchable;
    use InteractsWithQueue;
    use Queueable;

    public int $tries   = 1;
    public int $timeout = 1800;

    public function __construct(public string $exportId)
    {
    }

    public function handle(ReportExportService $service): void
    {
        $record = $service->find($this->exportId);
        if (!$record) {
            // Cleared cache, or a worker whose cache (CACHE_DRIVER / CACHE_PREFIX) is not the API's: show up as a failed job.
            throw new \RuntimeException('Report export ' . $this->exportId . ' not found in the cache of this queue worker.');
        }
        if ($record['status'] !== 'pending') {
            return;
        }

        try {
            // Core's builder queries scope by the session company; a queue worker has none.
            session(['company' => $record['company_uuid'], 'user' => $record['user_uuid']]);

            $context = ReportContextFactory::make($record['company_uuid'], $record['from'], $record['to'], $record['locale']);
            $runner  = new ReportRunner(DB::connection());

            if ($record['kind'] === 'saved') {
                $report = Report::where('uuid', $record['key'])->where('company_uuid', $record['company_uuid'])->firstOrFail();
                $query  = new SavedReportQuery(app(ReportSchemaRegistry::class), (array) $report->query_config, $context);
                $file   = $service->writeSaved($runner, $query, (string) $report->title, (string) ($report->public_id ?? 'report'), $context, $record['format']);
            } else {
                $template = (new ReportTemplateRegistry())->get($record['key'], $context->locale);
                $file     = $service->writeTemplate($runner, $template, $context, ReportRequest::fromArray($record['request'] ?? []), $record['format']);
            }

            $record = $service->complete($record, $file);
            $this->notify($record, false);
        } catch (\Throwable $e) {
            $message = $e instanceof ReportException ? $e->getMessage() : ReportText::get('export.failed_message', ['report' => $record['title'] ?? ''], $record['locale'] ?? null);
            report($e);
            $this->notify($service->fail($record, $message), true);
        }
    }

    protected function notify(array $record, bool $failed): void
    {
        $user = User::where('uuid', $record['user_uuid'])->first();
        $user?->notify(new ReportExportReady($record, $failed));
    }
}
