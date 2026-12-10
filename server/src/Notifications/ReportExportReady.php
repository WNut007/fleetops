<?php

namespace Fleetbase\FleetOps\Notifications;

use Fleetbase\FleetOps\Reporting\ReportText;
use Illuminate\Bus\Queueable;
use Illuminate\Notifications\Messages\BroadcastMessage;
use Illuminate\Notifications\Notification;

/**
 * Bell notification: a background report export finished (or failed). The tray shows `subject` and
 * `message`; `url` is the 7-day download link.
 */
class ReportExportReady extends Notification
{
    use Queueable;

    public static string $name        = 'Report Export Ready';
    public static string $description = 'Notification sent when a background report export is ready to download.';
    public static string $package     = 'fleet-ops';

    public function __construct(public array $export, public bool $failed = false)
    {
    }

    public function via($notifiable)
    {
        return ['database', 'broadcast'];
    }

    public function toArray($notifiable)
    {
        $locale  = $this->export['locale'] ?? null;
        $format  = $this->export['format'] === 'xlsx' ? 'Excel' : strtoupper((string) $this->export['format']);
        $replace = ['report' => $this->export['title'] ?? '', 'format' => $format, 'expires' => $this->export['expires_label'] ?? ''];

        return [
            'subject'   => ReportText::get($this->failed ? 'export.failed_subject' : 'export.ready_subject', $replace, $locale),
            'message'   => ReportText::get($this->failed ? 'export.failed_message' : 'export.ready_message', $replace, $locale),
            'export_id' => $this->export['id'],
            'url'       => $this->failed ? null : ($this->export['url'] ?? null),
            'status'    => $this->failed ? 'failed' : 'ready',
            'type'      => 'report-export',
        ];
    }

    public function toBroadcast($notifiable)
    {
        return new BroadcastMessage($this->toArray($notifiable));
    }
}
