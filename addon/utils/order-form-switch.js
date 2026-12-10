/**
 * Round 2 J: two order forms with clear names — ฟอร์มด่วน (the side panel) and ฟอร์มเต็ม (the order entry page).
 * Switching carries the order across (orderCreation.carry / takeCarried); "สร้างออเดอร์ใหม่" opens the form the user
 * used last, remembered per user in this browser only.
 */
export const ORDER_FORM_ROUTES = {
    quick: 'console.fleet-ops.operations.orders.index.new',
    full: 'console.fleet-ops.operations.order-entry',
    import: 'console.fleet-ops.operations.order-import',
};

const storageKey = (currentUser) => `fleetops:order-form:${currentUser?.id ?? currentUser?.user?.id ?? 'me'}`;

/** 'quick' (default) or 'full' */
export function lastOrderForm(currentUser) {
    try {
        return window.localStorage.getItem(storageKey(currentUser)) === 'full' ? 'full' : 'quick';
    } catch {
        return 'quick';
    }
}

export function rememberOrderForm(currentUser, form) {
    if (form !== 'quick' && form !== 'full') return;
    try {
        window.localStorage.setItem(storageKey(currentUser), form);
    } catch {
        // private mode / storage full: the default (ฟอร์มด่วน) is fine
    }
}

const list = (value) => (value?.toArray ? value.toArray() : Array.isArray(value) ? value : []);
const metaOf = (record) => {
    const meta = record?.meta;
    return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
};

/**
 * Something entered in ฟอร์มเต็ม that ฟอร์มด่วน has no field for (kept on the order, only not shown there):
 * item temperatures and drop-off time windows.
 */
export function quickFormHides(order) {
    const payload = order?.payload;
    if (!payload) return false;
    if (list(payload.entities).some((entity) => metaOf(entity).temperature)) return true;
    const stops = [...list(payload.waypoints).map((waypoint) => waypoint?.place ?? waypoint), payload.pickup, payload.dropoff].filter(Boolean);
    return stops.some((place) => metaOf(place).time_from || metaOf(place).time_to);
}
