import relativeAge from './relative-age';

/**
 * The live order panel's "GPS not updated" chip, with the rule of the server's gps_stale filter and the
 * tracker's stale-GPS warning: the assigned driver's location (driver.updated_at) is older than the company's
 * stale_location_threshold_seconds (live/orders meta.stale_after_seconds, default 300).
 *
 * @return {{ seconds: number, unit: string, count: number }|null} null when fresh, unknown or without a driver
 */
export default function gpsStaleness(driver, staleAfterSeconds = 300, now = Date.now()) {
    const updated = driver?.updated_at;
    if (!updated) return null;
    const time = updated instanceof Date ? updated.getTime() : new Date(updated).getTime();
    if (!Number.isFinite(time)) return null;
    const seconds = Math.floor((now - time) / 1000);
    if (seconds <= staleAfterSeconds) return null;
    const age = relativeAge(time, now);
    return { seconds, unit: age.unit, count: age.count };
}
