/**
 * cc-review-1 §9 (docs/ui-mockups/notify.png): Fleet-Ops notification events grouped for the settings page, with the
 * translation key of their Thai name and helper line. The server registers them with English names; anything not
 * listed falls into "other" and keeps the server's name and description.
 */
export const NOTIFICATION_GROUPS = [
    {
        key: 'orders',
        icon: 'package',
        events: ['OrderAssigned', 'OrderUnassigned', 'OrderDispatched', 'OrderDispatchFailed', 'OrderPing', 'OrderChanged', 'OrderCanceled', 'OrderCompleted', 'OrderFailed'],
    },
    { key: 'transit', icon: 'truck', events: ['LateDeparture', 'RouteDeviation', 'ProlongedStoppage', 'DriverArrivedAtGeofence'] },
];

const EVENT_KEYS = {
    OrderAssigned: 'order-assigned',
    OrderUnassigned: 'order-unassigned',
    OrderDispatched: 'order-dispatched',
    OrderDispatchFailed: 'order-dispatch-failed',
    OrderPing: 'order-ping',
    OrderChanged: 'order-changed',
    OrderCanceled: 'order-canceled',
    OrderCompleted: 'order-completed',
    OrderFailed: 'order-failed',
    LateDeparture: 'late-departure',
    RouteDeviation: 'route-deviation',
    ProlongedStoppage: 'prolonged-stoppage',
    DriverArrivedAtGeofence: 'driver-arrived-at-geofence',
};

/** "Fleetbase\\FleetOps\\Notifications\\OrderAssigned" → "OrderAssigned" */
export function eventClass(definition) {
    return String(definition ?? '')
        .split(/[\\/]/)
        .pop();
}

/** The translation key of an event ("order-assigned"), or null when it has no Thai name yet. */
export function eventKey(definition) {
    return EVENT_KEYS[eventClass(definition)] ?? null;
}

/** Group the registry: [{ key, icon, notifications: [...] }] in page order, "other" last, empty groups left out. */
export function groupNotifications(registry = []) {
    const groups = NOTIFICATION_GROUPS.map((group) => ({ ...group, notifications: [] }));
    const other = { key: 'other', icon: 'bell', notifications: [] };
    for (const notification of registry ?? []) {
        const name = eventClass(notification?.definition);
        const group = groups.find((g) => g.events.includes(name)) ?? other;
        group.notifications.push(notification);
    }
    for (const group of groups) {
        group.notifications.sort((a, b) => group.events.indexOf(eventClass(a.definition)) - group.events.indexOf(eventClass(b.definition)));
    }
    return [...groups, other].filter((group) => group.notifications.length);
}
