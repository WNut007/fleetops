/**
 * Customer history helpers for the order entry page (docs/order-entry/cc-order-entry.md §2): the customer's places by
 * how often they were used, and what "ทำซ้ำออเดอร์ล่าสุด" copies. Pure functions over loaded order records.
 */

const placeKey = (place) => place?.id ?? place?.uuid ?? place?.public_id ?? null;

/** Every place an order touches, in route order: waypoints, or pickup then drop-off. */
export function stopsOf(order) {
    const payload = order?.payload;
    if (!payload) return [];
    const waypoints = toArray(payload.waypoints);
    if (waypoints.length) return waypoints.map((waypoint) => waypoint?.place ?? null).filter(Boolean);
    return [payload.pickup, payload.dropoff].filter(Boolean);
}

/** Places used in these orders, most used first, then most recent; `role` says how they were mostly used. */
export function savedPlaces(orders = [], limit = 8) {
    const byKey = new Map();
    toArray(orders).forEach((order, orderIndex) => {
        const stops = stopsOf(order);
        stops.forEach((place, stopIndex) => {
            const key = placeKey(place);
            if (!key) return;
            const entry = byKey.get(key) ?? { place, key, count: 0, pickups: 0, firstSeen: orderIndex };
            entry.count += 1;
            if (stopIndex === 0 && stops.length > 1) entry.pickups += 1;
            byKey.set(key, entry);
        });
    });
    return [...byKey.values()]
        .sort((a, b) => b.count - a.count || a.firstSeen - b.firstSeen)
        .slice(0, limit)
        .map(({ place, key, count, pickups }) => ({ place, key, count, role: pickups * 2 > count ? 'pickup' : 'dropoff' }));
}

const ENTITY_FIELDS = ['name', 'type', 'description', 'sku', 'weight', 'weight_unit', 'length', 'width', 'height', 'dimensions_unit', 'declared_value', 'currency', 'price'];

/** Attributes for a fresh copy of an item (no ids, tracking or photos). */
export function entityCopyAttrs(entity) {
    const attrs = {};
    for (const field of ENTITY_FIELDS) {
        const value = entity?.[field];
        if (value !== undefined && value !== null && value !== '') attrs[field] = value;
    }
    const meta = entity?.meta;
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) attrs.meta = { ...meta };
    if (entity?.destination_uuid) attrs.destination_uuid = entity.destination_uuid;
    if (!attrs.type) attrs.type = 'entity';
    return attrs;
}

/** What a repeat copies: stops (same saved places), items, notes. Order type, dates, driver and references are not copied. */
export function repeatPlan(order) {
    const payload = order?.payload;
    const waypoints = toArray(payload?.waypoints);
    return {
        multi: waypoints.length > 0,
        stops: stopsOf(order),
        pickup: waypoints.length ? null : (payload?.pickup ?? null),
        dropoff: waypoints.length ? null : (payload?.dropoff ?? null),
        entities: toArray(payload?.entities).map(entityCopyAttrs),
        notes: order?.notes ?? null,
        orderConfigId: order?.order_config_uuid ?? null,
        orderConfigName: order?.order_config?.name ?? order?.type ?? null,
    };
}

function toArray(list) {
    if (!list) return [];
    if (Array.isArray(list)) return list;
    if (typeof list.toArray === 'function') return list.toArray();
    return Array.from(list);
}

export const FREQUENT_AT = 3;

/** Items this customer ordered before, most ordered first, with the last known unit and weight per unit. */
export function itemSuggestions(orders = []) {
    const byName = new Map();
    toArray(orders).forEach((order, orderIndex) => {
        for (const entity of toArray(order?.payload?.entities)) {
            const name = String(entity?.name ?? '').trim();
            if (!name) continue;
            const key = name.toLowerCase();
            const meta = entity?.meta && typeof entity.meta === 'object' ? entity.meta : {};
            const entry = byName.get(key) ?? { name, sku: entity?.sku ?? null, unit: meta.unit ?? null, unitWeight: null, count: 0, firstSeen: orderIndex };
            entry.count += 1;
            if (entry.unitWeight === null) {
                const unitWeight = Number(meta.unit_weight);
                if (Number.isFinite(unitWeight) && meta.unit_weight !== null && meta.unit_weight !== '') entry.unitWeight = unitWeight;
            }
            byName.set(key, entry);
        }
    });
    return [...byName.values()]
        .sort((a, b) => b.count - a.count || a.firstSeen - b.firstSeen)
        .map(({ name, sku, unit, unitWeight, count }) => ({ name, sku, unit, unitWeight, count, frequent: count >= FREQUENT_AT }));
}

/** Suggestions matching what is typed (name or SKU), at most `limit`. */
export function matchSuggestions(suggestions, text, limit = 8) {
    const q = String(text ?? '')
        .trim()
        .toLowerCase();
    if (!q) return suggestions.slice(0, limit);
    return suggestions
        .filter(
            (s) =>
                s.name.toLowerCase().includes(q) ||
                String(s.sku ?? '')
                    .toLowerCase()
                    .includes(q)
        )
        .slice(0, limit);
}
