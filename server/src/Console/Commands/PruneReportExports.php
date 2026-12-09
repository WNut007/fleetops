<?php

namespace Fleetbase\FleetOps\Console\Commands;

use Fleetbase\FleetOps\Reporting\Export\ReportExportService;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Storage;

/**
 * Deletes background report export files whose 7-day download link has expired (one day of margin).
 */
class PruneReportExports extends Command
{
    protected $signature = 'fleetops:prune-report-exports {--dry-run : List what would be deleted}';

    protected $description = 'Deletes report export files older than their 7-day download link.';

    public function handle(): int
    {
        $disk    = Storage::disk(config('filesystems.default'));
        $cutoff  = now()->subDays(ReportExportService::TTL_DAYS + 1)->getTimestamp();
        $deleted = 0;

        foreach ($disk->allFiles(ReportExportService::DIRECTORY) as $file) {
            try {
                if ($disk->lastModified($file) >= $cutoff) {
                    continue;
                }
                if (!$this->option('dry-run')) {
                    $disk->delete($file);
                }
                $deleted++;
            } catch (\Throwable $e) {
                $this->warn('Skipped ' . $file . ': ' . $e->getMessage());
            }
        }

        $this->info(($this->option('dry-run') ? 'Would delete ' : 'Deleted ') . $deleted . ' expired report export file(s).');

        return self::SUCCESS;
    }
}
