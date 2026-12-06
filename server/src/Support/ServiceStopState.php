<?php

namespace Fleetbase\FleetOps\Support;

use Fleetbase\FleetOps\Models\TrackingNumber;
use Fleetbase\FleetOps\Models\TrackingStatus;

/**
 * Where a stop stands, read from its tracking number's latest status: the fields the driver app
 * shows per stop (done tick, "delivered 10:05"). Used for pickup/drop-off endpoints, which have
 * no stop record of their own, and for the finish time of stop records.
 */
class ServiceStopState
{
    /**
     * @return array{tracking: ?string, status: ?string, status_code: ?string, complete: bool, completed_at: ?string}
     */
    public static function fromTrackingNumber(?TrackingNumber $trackingNumber): array
    {
        $status = $trackingNumber ? static::latestStatus($trackingNumber) : null;

        return [
            'tracking'     => $trackingNumber?->tracking_number,
            'status'       => $status?->status,
            'status_code'  => $status?->code,
            'complete'     => (bool) ($status?->complete ?? false),
            'completed_at' => static::completedAt($status),
        ];
    }

    public static function fromTrackingNumberUuid(?string $uuid): array
    {
        return static::fromTrackingNumber($uuid ? TrackingNumber::where('uuid', $uuid)->first() : null);
    }

    /** ISO time the stop was finished, when its latest status finished it. */
    public static function completedAt(?TrackingStatus $status): ?string
    {
        if (!$status || !$status->complete || !$status->created_at) {
            return null;
        }

        return $status->created_at->toIso8601String();
    }

    public static function latestStatus(TrackingNumber $trackingNumber): ?TrackingStatus
    {
        if ($trackingNumber->status_uuid) {
            $linked = TrackingStatus::where('uuid', $trackingNumber->status_uuid)->first();
            if ($linked) {
                return $linked;
            }
        }

        return TrackingStatus::where('tracking_number_uuid', $trackingNumber->uuid)->latest()->orderByDesc('id')->first();
    }
}
