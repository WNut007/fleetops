/**
 * Item grid rules (docs/order-entry/cc-order-entry.md §3), kept free of Ember so they stay fast and testable.
 *
 * Storage (no schema change): quantity, unit, weight per unit and temperature live in entity.meta; entity.weight holds
 * the line weight in kg (quantity × weight per unit) so the API, pricing and documents see real weights.
 * The line number (#) is always the position in payload.entities; documents and the API use that order.
 */
export const PAGE_SIZES = [50, 100, 200];
export const DEFAULT_PAGE_SIZE = 50;
export const SUGGEST_EXCEL_OVER = 400;

/** Common units (the product model has no per-product units yet; see progress.md). */
export const UNITS = ['ชิ้น', 'กล่อง', 'ลัง', 'ตะกร้า', 'ถุง', 'แพ็ค', 'พาเลท', 'กก.', 'ตัน', 'ลิตร'];

/** Temperature: short list with swatches (theme tokens, no hard-coded colours). */
export const TEMPERATURES = [
    { value: 'ambient', color: 'var(--text-muted)' },
    { value: 'chilled', color: 'var(--accent)' },
    { value: 'frozen', color: 'var(--progress)' },
];

/** Cells that can be edited, in Tab order. */
export const EDIT_FIELDS = ['name', 'quantity', 'unit', 'unit_weight', 'destination', 'temperature'];

const WEIGHT_TO_KG = { kg: 1, g: 0.001, t: 1000, ton: 1000, lb: 0.45359237, oz: 0.028349523 };

export function toNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(String(value).replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
}

export function round(value, digits = 3) {
    const f = 10 ** digits;
    return Math.round(value * f) / f;
}

export function getMeta(entity) {
    const meta = entity?.meta;
    return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
}

export function weightInKg(value, unit = 'kg') {
    const n = toNumber(value);
    if (n === null) return 0;
    return n * (WEIGHT_TO_KG[String(unit || 'kg').toLowerCase()] ?? 1);
}

export function quantityOf(entity) {
    const q = toNumber(getMeta(entity).quantity);
    return q === null ? 1 : q;
}

/** Weight per unit in kg: meta.unit_weight, else the line weight spread over the quantity. */
export function unitWeightOf(entity) {
    const meta = getMeta(entity);
    const w = toNumber(meta.unit_weight);
    if (w !== null) return w;
    const line = weightInKg(entity?.weight, entity?.weight_unit);
    const q = quantityOf(entity);
    return line && q ? round(line / q) : null;
}

export function lineWeightKg(entity) {
    const w = toNumber(getMeta(entity).unit_weight);
    if (w !== null) return round(w * quantityOf(entity));
    return round(weightInKg(entity?.weight, entity?.weight_unit));
}

/** The attributes to write when quantity or weight per unit change: meta + the line weight. */
export function weightAttrs(entity, changes = {}) {
    const meta = { ...getMeta(entity), ...changes };
    const q = toNumber(meta.quantity) ?? 1;
    const w = toNumber(meta.unit_weight);
    const attrs = { meta };
    if (w !== null) {
        attrs.weight = String(round(q * w));
        attrs.weight_unit = 'kg';
    }
    return attrs;
}

export function totals(entities = []) {
    let quantity = 0;
    let weight = 0;
    let value = 0;
    for (const entity of entities) {
        quantity += quantityOf(entity);
        weight += lineWeightKg(entity);
        value += toNumber(entity?.declared_value) ?? 0;
    }
    return { lines: entities.length, quantity: round(quantity), weight: round(weight), value: round(value, 2) };
}

/** rows: [{ entity, line }] in line order. 'newest' shows the last added first; '#' is unchanged. */
export function sortRows(rows, mode) {
    return mode === 'newest' ? [...rows].reverse() : rows;
}

export function filterRows(rows, query) {
    const q = String(query ?? '')
        .trim()
        .toLowerCase();
    if (!q) return rows;
    return rows.filter(({ entity, line }) => {
        const meta = getMeta(entity);
        return `${line} ${entity?.name ?? ''} ${entity?.sku ?? ''} ${meta.unit ?? ''}`.toLowerCase().includes(q);
    });
}

export function pageCount(total, size) {
    return Math.max(1, Math.ceil(total / size));
}

export function paginate(rows, page, size) {
    const last = pageCount(rows.length, size);
    const current = Math.min(Math.max(1, page), last);
    return {
        rows: rows.slice((current - 1) * size, current * size),
        page: current,
        pages: last,
        from: rows.length ? (current - 1) * size + 1 : 0,
        to: Math.min(current * size, rows.length),
    };
}

/** Undo for every edit, bulk change and delete; each step knows how to put things back. */
export class UndoStack {
    #steps = [];
    constructor(limit = 200) {
        this.limit = limit;
    }
    push(step) {
        this.#steps.push(step);
        if (this.#steps.length > this.limit) this.#steps.shift();
        return step;
    }
    get size() {
        return this.#steps.length;
    }
    get last() {
        return this.#steps[this.#steps.length - 1] ?? null;
    }
    undo() {
        const step = this.#steps.pop();
        if (step) step.undo();
        return step ?? null;
    }
    clear() {
        this.#steps = [];
    }
}
