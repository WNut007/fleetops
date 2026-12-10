<?php

namespace Fleetbase\FleetOps\Notifications;

use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Support\MailText;
use Fleetbase\FleetOps\Support\TrackingCode;
use Illuminate\Bus\Queueable;
use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;

/**
 * DriverArrivedAtGeofence.
 *
 * Sent to the order customer when a driver enters the geofence associated
 * with the order's current destination waypoint.
 *
 * Delivery channels: mail and database.
 */
class DriverArrivedAtGeofence extends Notification
{
    use Queueable;

    /**
     * The order associated with the arrival.
     */
    protected Order $order;

    /**
     * The geofence that was entered (Zone or ServiceArea).
     */
    protected $geofence;

    /**
     * Create a new DriverArrivedAtGeofence notification.
     *
     * @param mixed $geofence Zone or ServiceArea
     */
    public function __construct(Order $order, $geofence)
    {
        $this->order    = $order;
        $this->geofence = $geofence;
    }

    /**
     * Get the notification's delivery channels.
     */
    public function via($notifiable): array
    {
        return ['mail', 'database'];
    }

    /**
     * Get the mail representation of the notification.
     */
    public function toMail($notifiable): MailMessage
    {
        $locale   = MailText::localeFor($notifiable);
        $tracking = $this->tracking();

        return MailText::message(
            $locale,
            MailText::get($locale, 'arrived.subject', ['tracking' => $tracking]),
            [$this->arrivedLine($locale), MailText::get($locale, 'arrived.ready')],
            TrackingCode::pageUrl($tracking, $this->order->company_uuid)
        );
    }

    /**
     * Get the array representation of the notification (database channel).
     */
    public function toArray($notifiable): array
    {
        return [
            'event'         => 'driver.arrived_at_geofence',
            'order_id'      => $this->order->public_id,
            'order_uuid'    => $this->order->uuid,
            'geofence_id'   => $this->geofence->public_id ?? null,
            'geofence_name' => $this->geofence->name ?? null,
            'message'       => $this->arrivedLine(MailText::localeFor($notifiable)),
        ];
    }

    protected function arrivedLine(string $locale): string
    {
        $place = $this->geofence->name ?? null;

        return MailText::get($locale, 'arrived.line', [
            'place'    => $place ? ($locale === 'th' ? " {$place} " : $place) : MailText::get($locale, 'arrived.your_place'),
            'tracking' => $this->tracking(),
        ]);
    }

    protected function tracking(): ?string
    {
        return $this->order->tracking ?: ($this->order->public_id ?? $this->order->uuid);
    }
}
