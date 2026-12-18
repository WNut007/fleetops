import { debug } from '@ember/debug';

/**
 * The live order panel's status pill: the order's status / activity code -> an i18n label key and a colour
 * category (the shared status tokens: --closed grey, --pending orange, --progress blue, --complete green,
 * --over red). Custom order-config activities are listed by their code; anything unknown keeps the activity's
 * own name in the progress colour, and is reported once per code in development.
 *
 *   waiting / to assign       -> closed or pending
 *   in progress               -> progress
 *   milestone / delivered     -> complete
 *   cancelled                 -> closed
 *   failed                    -> over
 */
export const ORDER_STATUS_MAP = {
    created: { key: 'created', tone: 'closed' },
    pending: { key: 'pending', tone: 'pending' },
    awaiting_assignment: { key: 'awaiting-assignment', tone: 'closed' },
    scheduled: { key: 'scheduled', tone: 'pending' },
    dispatched: { key: 'dispatched', tone: 'pending' },
    assigned: { key: 'assigned', tone: 'pending' },
    started: { key: 'started', tone: 'progress' },
    enroute: { key: 'enroute', tone: 'progress' },
    driver_enroute: { key: 'enroute', tone: 'progress' },
    in_progress: { key: 'in-progress', tone: 'progress' },
    picked_up: { key: 'picked-up', tone: 'progress' },
    loaded: { key: 'loaded', tone: 'progress' },
    in_transit: { key: 'in-transit', tone: 'progress' },
    arrived: { key: 'arrived', tone: 'progress' },
    arrived_port: { key: 'arrived-port', tone: 'pending' },
    customs_cleared: { key: 'customs-cleared', tone: 'complete' },
    photo_taken: { key: 'photo-taken', tone: 'complete' },
    delivered: { key: 'delivered', tone: 'complete' },
    completed: { key: 'completed', tone: 'complete' },
    installing: { key: 'installing', tone: 'progress' },
    installed: { key: 'installed', tone: 'complete' },
    accepted: { key: 'accepted', tone: 'complete' },
    accepted_with_notes: { key: 'accepted-with-notes', tone: 'pending' },
    canceled: { key: 'canceled', tone: 'closed' },
    cancelled: { key: 'canceled', tone: 'closed' },
    order_canceled: { key: 'canceled', tone: 'closed' },
    expired: { key: 'expired', tone: 'closed' },
    failed: { key: 'failed', tone: 'over' },
};

export const STATUS_LABEL_PREFIX = 'order-status-pill';

const normalizeCode = (code) =>
    String(code ?? '')
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_');

const humanize = (code) => {
    const words = normalizeCode(code).replace(/_/g, ' ').trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : '';
};

const reported = new Set();

/**
 * @param {object} order  an order (model or index payload): status, latest_status (config name), latest_status_code
 * @return {{ code: string, key: string|null, tone: string, fallbackLabel: string|null, known: boolean }}
 *   key: the i18n key under order-status-pill (null when unknown); fallbackLabel: what to show when unknown
 */
export default function orderStatusDisplay(order) {
    const code = normalizeCode(order?.status ?? order?.latest_status_code);
    // A created order nobody drives yet is "waiting for assignment" (the panel's รอมอบหมาย)
    const hasDriver = Boolean(order?.driver_assigned_uuid ?? order?.has_driver_assigned ?? order?.driver_assigned?.id);
    const effective = code === 'created' && !hasDriver ? 'awaiting_assignment' : code;
    const known = ORDER_STATUS_MAP[effective];

    if (known) {
        return { code: effective, key: known.key, tone: known.tone, fallbackLabel: null, known: true };
    }

    const latestMatches = normalizeCode(order?.latest_status_code) === code && order?.latest_status;
    const fallbackLabel = (latestMatches ? order.latest_status : null) ?? humanize(code);
    if (code && !reported.has(code)) {
        reported.add(code);
        debug(`[order-status-display] no label for status "${code}"; showing "${fallbackLabel}" in the progress colour`);
    }
    return { code, key: null, tone: 'progress', fallbackLabel: fallbackLabel || null, known: false };
}
