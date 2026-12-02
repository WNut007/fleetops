/**
 * Coarse age of a timestamp for "updated ..." lines: { unit, count } with unit one of
 * now (< 1 min), minutes, hours, days. Returns null for a missing / invalid date.
 * The words come from the i18n files (fleetops-ui.components.map.marker-card.vehicle.age.*).
 */
export default function relativeAge(date, now = Date.now()) {
    if (!date) {
        return null;
    }
    const time = date instanceof Date ? date.getTime() : new Date(date).getTime();
    if (!Number.isFinite(time)) {
        return null;
    }
    const minutes = Math.floor(Math.max(0, now - time) / 60000);
    if (minutes < 1) return { unit: 'now', count: 0 };
    if (minutes < 60) return { unit: 'minutes', count: minutes };
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return { unit: 'hours', count: hours };
    return { unit: 'days', count: Math.floor(hours / 24) };
}
