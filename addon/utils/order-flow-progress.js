import normalizeOrderConfigFlow, { getOrderConfigFlowRootCode } from './normalize-order-config-flow';

/** Longest flow walked (guards against loops in a hand-edited config). */
const MAX_COLUMNS = 40;

const lower = (value) =>
    String(value ?? '')
        .trim()
        .toLowerCase();

/**
 * An order's progress through its order config flow (9b-2 flow.png), as columns of steps left to right. Steps that
 * follow the same step share a column (parallel or alternative steps share one card).
 *
 * Each step's state:
 *   done     — a tracking status with its code exists (`at` = when, the latest one)
 *   current  — the order is still running and this is the only step that can follow the latest done step
 *   pending  — not reached yet
 *   skipped  — an alternative that was not taken (a sibling was done, the flow moved past it, or the order ended)
 *
 * @param {Object|Array} flow                order_config.flow
 * @param {Array} trackingStatuses           [{ code, created_at }]
 * @param {Object} options                   { ended: order completed/canceled, initial: lifecycle initial code }
 * @returns {Array<{ index: number, steps: Array }>}
 */
export default function orderFlowProgress(flow, trackingStatuses = [], { ended = false, initial = null } = {}) {
    const steps = normalizeOrderConfigFlow(flow ?? {});
    const root = getOrderConfigFlowRootCode(steps, initial);
    if (!root || !steps[root]) return [];

    const doneAt = new Map();
    (trackingStatuses ?? []).forEach((entry) => {
        const code = lower(entry?.code);
        if (!code) return;
        const at = entry?.created_at ?? null;
        const previous = doneAt.get(code);
        if (previous === undefined || (at && (!previous || new Date(at) > new Date(previous)))) doneAt.set(code, at);
    });
    const isDone = (code) => doneAt.has(lower(code));

    const columns = [];
    const seen = new Set([root]);
    let frontier = [root];
    while (frontier.length && columns.length < MAX_COLUMNS) {
        columns.push(frontier);
        const next = [];
        frontier.forEach((code) => {
            (steps[code]?.activities ?? []).forEach((child) => {
                if (!steps[child] || seen.has(child)) return;
                seen.add(child);
                next.push(child);
            });
        });
        frontier = next;
    }

    // the latest done step, by time (ties: the furthest along the flow)
    let latest = null;
    columns.forEach((codes, index) =>
        codes.forEach((code) => {
            if (!isDone(code)) return;
            const at = doneAt.get(lower(code));
            const time = at ? new Date(at).getTime() : 0;
            if (!latest || time > latest.time || (time === latest.time && index >= latest.index)) latest = { code, index, time };
        })
    );

    const nextSteps = latest ? (steps[latest.code]?.activities ?? []).filter((code) => steps[code] && !isDone(code)) : [];
    const currentCode = !ended && nextSteps.length === 1 ? nextSteps[0] : null;

    return columns.map((codes, index) => {
        const columnHasDone = codes.some(isDone);
        return {
            index,
            steps: codes.map((code) => {
                const step = steps[code];
                let state = 'pending';
                if (isDone(code)) state = 'done';
                else if (code === currentCode) state = 'current';
                else if (ended || columnHasDone || (latest && index < latest.index)) state = 'skipped';
                return {
                    code,
                    status: step.status ?? code,
                    details: step.details ?? null,
                    state,
                    at: doneAt.get(lower(code)) ?? null,
                    requirePod: Boolean(step.require_pod),
                    isEnd: (step.activities ?? []).length === 0,
                    complete: Boolean(step.complete),
                    alternatives: codes.length > 1,
                };
            }),
        };
    });
}
