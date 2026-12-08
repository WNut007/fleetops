<?php

namespace Fleetbase\FleetOps\Jobs;

use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Support\RecipientTracking;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;

/**
 * The job started: each recipient stop gets its tracking link by SMS (request 9). Once per link —
 * a stop that already got its (still valid) link is skipped, so a repeat start or re-dispatch does
 * not text the recipient again.
 */
class SendRecipientTrackingLinks implements ShouldQueue
{
    use Dispatchable;
    use InteractsWithQueue;
    use Queueable;

    public $tries   = 1;
    public $timeout = 60;

    public function __construct(public string $orderUuid)
    {
    }

    public function handle(): void
    {
        $order = Order::where('uuid', $this->orderUuid)->with(['trackingNumber', 'payload', 'customer'])->first();
        if ($order) {
            RecipientTracking::sendLinks($order);
        }
    }
}
