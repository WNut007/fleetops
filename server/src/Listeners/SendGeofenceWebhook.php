<?php

namespace Fleetbase\FleetOps\Listeners;

use Fleetbase\Listeners\SendResourceLifecycleWebhook;

/**
 * Delivers geofence events to the company's webhooks.
 *
 * The geofence events carry the same context as a resource lifecycle event but are not one, and the core listener
 * only describes its own event class: without this every geofence crossing ended as a failed job.
 */
class SendGeofenceWebhook extends SendResourceLifecycleWebhook
{
    public function getHumanReadableEventDescription($event)
    {
        $subject = data_get($event->getEventData(), 'subject.name') ?? ucfirst($event->subjectType);

        return trim("{$subject} {$event->eventName} geofence {$event->modelRecordName}");
    }
}
