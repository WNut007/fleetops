/**
 * Many orders from Excel (docs/order-entry/cc-order-entry.md §4; bulkorder.png): template columns, column mapping,
 * parsing, grouping rows into orders and the review checks. Pure functions; the page wires them to the UI.
 *
 * Rows that share a เลขอ้างอิง become one order with several items; a row without one is its own order.
 */

/** Template columns, in template order. `aliases` help map customer files automatically. */
export const COLUMNS = [
    { key: 'reference', th: 'เลขอ้างอิง', en: 'Reference', aliases: ['ref', 'po', 'เลขที่', 'เลขที่เอกสาร', 'order no', 'เลขที่ใบสั่ง', 'internal id'] },
    { key: 'date', th: 'วันที่ส่ง', en: 'Delivery date', aliases: ['date', 'วันที่', 'วันส่ง', 'delivery'] },
    { key: 'time_from', th: 'ส่งตั้งแต่', en: 'From', aliases: ['เวลาเริ่ม', 'time from', 'from time'] },
    { key: 'time_to', th: 'ส่งไม่เกิน', en: 'Until', aliases: ['เวลาสิ้นสุด', 'time to', 'to time', 'ภายใน'] },
    { key: 'pickup_name', th: 'จุดรับ', en: 'Pickup', aliases: ['ต้นทาง', 'pickup name', 'คลัง', 'origin'] },
    { key: 'dropoff_name', th: 'จุดส่ง', en: 'Drop-off', aliases: ['ปลายทาง', 'ชื่อร้าน', 'ร้าน', 'ผู้รับ', 'destination', 'customer name', 'ship to'] },
    { key: 'dropoff_address', th: 'ที่อยู่จุดส่ง', en: 'Drop-off address', aliases: ['ที่อยู่', 'address', 'ที่อยู่ผู้รับ', 'ที่อยู่จัดส่ง', 'street'] },
    { key: 'dropoff_tambon', th: 'ตำบล', en: 'Sub-district', aliases: ['แขวง', 'ตำบล/แขวง', 'sub-district', 'subdistrict', 'tambon'] },
    { key: 'dropoff_amphoe', th: 'อำเภอ', en: 'District', aliases: ['เขต', 'อำเภอ/เขต', 'district', 'amphoe'] },
    { key: 'dropoff_province', th: 'จังหวัด', en: 'Province', aliases: ['province', 'changwat'] },
    { key: 'dropoff_postcode', th: 'รหัสไปรษณีย์', en: 'Postcode', aliases: ['ไปรษณีย์', 'postcode', 'postal code', 'zip', 'zipcode'] },
    { key: 'contact_name', th: 'ผู้ติดต่อ', en: 'Contact', aliases: ['ชื่อผู้ติดต่อ', 'contact name', 'ผู้รับสินค้า'] },
    { key: 'contact_phone', th: 'เบอร์โทร', en: 'Phone', aliases: ['โทร', 'โทรศัพท์', 'phone', 'tel', 'mobile', 'เบอร์'] },
    { key: 'item_name', th: 'สินค้า', en: 'Item', aliases: ['ชื่อสินค้า', 'รายการ', 'item', 'product', 'description', 'sku name'] },
    { key: 'quantity', th: 'จำนวน', en: 'Quantity', aliases: ['qty', 'quantity', 'จำนวนสินค้า'] },
    { key: 'unit', th: 'หน่วย', en: 'Unit', aliases: ['unit', 'uom'] },
    { key: 'unit_weight', th: 'น้ำหนักต่อหน่วย (กก.)', en: 'Weight per unit (kg)', aliases: ['น้ำหนัก/หน่วย', 'น้ำหนักต่อหน่วย', 'unit weight', 'kg/unit', 'weight per unit'] },
    { key: 'temperature', th: 'อุณหภูมิ', en: 'Temperature', aliases: ['temp', 'temperature'] },
    { key: 'notes', th: 'หมายเหตุ', en: 'Notes', aliases: ['note', 'notes', 'remark', 'remarks', 'คำแนะนำ'] },
];

export const REQUIRED = ['dropoff_address', 'item_name'];
export const COLUMN_KEYS = COLUMNS.map((column) => column.key);
const TEMPERATURE_WORDS = { ambient: ['ปกติ', 'ambient', 'dry', 'แห้ง'], chilled: ['แช่เย็น', 'เย็น', 'chilled', 'chill', 'cold'], frozen: ['แช่แข็ง', 'frozen', 'freeze'] };

export function normalizeHeader(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(/\(.*?\)/g, ' ')
        .replace(/[\s_.:*#-]+/g, ' ')
        .trim();
}

/** { columnIndex: key } for the headers we recognise; each key is used once (first match wins). */
export function autoMap(headers = []) {
    const mapping = {};
    const used = new Set();
    const candidates = COLUMNS.map((column) => ({ key: column.key, names: [column.th, column.en, ...column.aliases].map(normalizeHeader) }));
    // exact names first, then "contains" so "ที่อยู่จุดส่ง (บ้านเลขที่ ถนน)" still maps
    for (const exact of [true, false]) {
        headers.forEach((header, index) => {
            if (mapping[index] !== undefined) return;
            const h = normalizeHeader(header);
            if (!h) return;
            const match = candidates.find(({ key, names }) => !used.has(key) && names.some((name) => (exact ? h === name : h.includes(name) && name.length >= 3)));
            if (match) {
                mapping[index] = match.key;
                used.add(match.key);
            }
        });
    }
    return mapping;
}

/** A remembered mapping (by header text) applied to this file's headers. */
export function applySavedMapping(headers = [], saved = {}) {
    const mapping = {};
    headers.forEach((header, index) => {
        const key = saved[normalizeHeader(header)];
        if (key && COLUMN_KEYS.includes(key)) mapping[index] = key;
    });
    return mapping;
}

/** What to remember for a customer: header text -> key. */
export function mappingToSave(headers = [], mapping = {}) {
    const saved = {};
    for (const [index, key] of Object.entries(mapping)) {
        const header = normalizeHeader(headers[index]);
        if (header && key) saved[header] = key;
    }
    return saved;
}

export function missingRequired(mapping = {}) {
    const keys = new Set(Object.values(mapping));
    return REQUIRED.filter((key) => !keys.has(key));
}

/** The first row with at least two recognised headers is the header row (title rows above it are skipped). */
export function findHeaderRow(rows = [], scan = 10) {
    for (let i = 0; i < Math.min(rows.length, scan); i++) {
        if (Object.keys(autoMap(rows[i] ?? [])).length >= 2) return i;
    }
    return 0;
}

/** Sheet rows (arrays) -> records { row (Excel row number), values: { key: text } }; blank rows dropped. */
export function toRecords(rows = [], headerRow = 0, mapping = {}) {
    const records = [];
    for (let i = headerRow + 1; i < rows.length; i++) {
        const values = {};
        let any = false;
        for (const [index, key] of Object.entries(mapping)) {
            const raw = rows[i]?.[index];
            const text = raw === null || raw === undefined ? '' : raw instanceof Date ? raw : String(raw).trim();
            values[key] = text;
            if (text !== '') any = true;
        }
        if (any) records.push({ row: i + 1, values });
    }
    return records;
}

export function toNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(String(value).replace(/[,\s]/g, ''));
    return Number.isFinite(n) ? n : NaN;
}

/** Excel serial, Date, d/m/yyyy (Buddhist year accepted), yyyy-mm-dd -> 'yyyy-MM-dd' or null. */
export function parseDate(value) {
    if (value === null || value === undefined || value === '') return null;
    const pad = (n) => String(n).padStart(2, '0');
    const iso = (y, m, d) => {
        if (y > 2400) y -= 543;
        const date = new Date(Date.UTC(y, m - 1, d));
        if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
        return `${y}-${pad(m)}-${pad(d)}`;
    };
    if (value instanceof Date && !isNaN(value)) return iso(value.getFullYear(), value.getMonth() + 1, value.getDate());
    const text = String(value).trim();
    if (/^\d{5}(\.\d+)?$/.test(text)) {
        const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(text)) * 86400000);
        return iso(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
    }
    let m = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
    m = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
    if (m) {
        let y = Number(m[3]);
        if (y < 100) y += y > 50 ? 2500 : 2000;
        return iso(y, Number(m[2]), Number(m[1]));
    }
    return null;
}

/** '8', '08:00', '8.30', Excel day fraction -> 'HH:mm' or null. */
export function parseTime(value) {
    if (value === null || value === undefined || value === '') return null;
    const text = String(value).trim();
    const pad = (n) => String(n).padStart(2, '0');
    if (/^0?\.\d+$/.test(text)) {
        const minutes = Math.round(Number(text) * 24 * 60);
        return `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`;
    }
    const m = text.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(?:น\.?)?$/);
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2] ?? 0);
    return h < 24 && min < 60 ? `${pad(h)}:${pad(min)}` : null;
}

export function parseTemperature(value) {
    const text = String(value ?? '')
        .trim()
        .toLowerCase();
    if (!text) return null;
    for (const [key, words] of Object.entries(TEMPERATURE_WORDS)) if (words.some((word) => text.includes(word))) return key;
    return undefined;
}

export function normalizeName(text) {
    return String(text ?? '')
        .toLowerCase()
        .replace(/(สาขา|branch|บจก\.?|บริษัท|จำกัด|\(มหาชน\)|co\.?,?\s*ltd\.?)/g, ' ')
        .replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
}

/** The saved place whose name matches (same letters ignoring spacing/prefixes, or one contains the other). */
export function matchPlace(name, places = []) {
    const n = normalizeName(name);
    if (n.length < 3) return null;
    let best = null;
    for (const place of places) {
        const p = normalizeName(place?.name);
        if (!p) continue;
        if (p === n) return place;
        if (!best && p.length >= 3 && (p.includes(n) || n.includes(p))) best = place;
    }
    return best;
}

/** Rows -> orders: same reference = one order; otherwise one order per row. */
export function groupOrders(records = []) {
    const orders = [];
    const byRef = new Map();
    for (const record of records) {
        const ref = String(record.values.reference ?? '').trim();
        if (ref && byRef.has(ref)) {
            byRef.get(ref).records.push(record);
            continue;
        }
        const order = { key: ref ? `ref:${ref}` : `row:${record.row}`, reference: ref || null, records: [record] };
        if (ref) byRef.set(ref, order);
        orders.push(order);
    }
    return orders;
}

const issue = (field, code, level, params = {}, fix = null) => ({ field, code, level, params, fix });

/**
 * Checks for one order (its first row carries the stop; every row an item).
 * ctx: { thaiAddress (lookupPostcode/search), places (saved places), capacityKg, seen (Map for duplicates) }
 * -> { status: 'ready'|'fix'|'check'|'duplicate', issues: [{ row, field, code, level, params, fix }], weight }
 */
export function checkOrder(order, ctx = {}) {
    const issues = [];
    const head = order.records[0];
    const v = head.values;
    const add = (row, item) => issues.push({ row, ...item });

    if (!String(v.dropoff_address ?? '').trim() && !String(v.dropoff_name ?? '').trim()) add(head.row, issue('dropoff_address', 'required', 'error'));
    if (v.date !== undefined && v.date !== '' && !parseDate(v.date)) add(head.row, issue('date', 'bad-date', 'error'));

    // Thai postcode: must exist; when it does not, or does not match the province, offer the one the ตำบล points to
    const postcode = String(v.dropoff_postcode ?? '').replace(/\s/g, '');
    if (ctx.thaiAddress?.loaded) {
        const known = /^\d{5}$/.test(postcode) ? ctx.thaiAddress.lookupPostcode(postcode) : [];
        const byName = [v.dropoff_tambon, v.dropoff_amphoe, v.dropoff_province].some((part) => String(part ?? '').trim())
            ? ctx.thaiAddress.search(`${v.dropoff_tambon ?? ''} ${v.dropoff_amphoe ?? ''} ${v.dropoff_province ?? ''}`, 3)
            : [];
        const province = String(v.dropoff_province ?? '').trim();
        const mismatch = known.length && province && !known.some((entry) => entry.province.includes(province) || province.includes(entry.province));
        if (postcode && (!known.length || mismatch)) {
            const suggestion = byName.length === 1 ? byName[0].postcode : null;
            add(
                head.row,
                issue('dropoff_postcode', mismatch ? 'postcode-province' : 'postcode-unknown', 'error', { postcode }, suggestion ? { field: 'dropoff_postcode', value: suggestion } : null)
            );
        } else if (!postcode && byName.length === 1) {
            add(head.row, issue('dropoff_postcode', 'postcode-missing', 'warning', {}, { field: 'dropoff_postcode', value: byName[0].postcode }));
        }
    }

    // saved place with a matching name: use it instead of a new address
    const place = matchPlace(v.dropoff_name, ctx.places);
    if (place && !order.placeId) add(head.row, issue('dropoff_name', 'saved-place', 'warning', { name: place.name }, { placeId: place.id ?? place.key ?? null }));

    if (!parseTime(v.time_from) && !parseTime(v.time_to) && (v.time_from !== undefined || v.time_to !== undefined)) {
        add(head.row, issue('time_from', 'no-window', 'warning', {}, { field: 'time_from', value: '08:00', also: { field: 'time_to', value: '17:00' } }));
    }

    let weight = 0;
    for (const record of order.records) {
        const r = record.values;
        if (!String(r.item_name ?? '').trim()) add(record.row, issue('item_name', 'required', 'error'));
        const qty = toNumber(r.quantity);
        if (Number.isNaN(qty) || (qty !== null && qty <= 0)) add(record.row, issue('quantity', 'bad-number', 'error'));
        const w = toNumber(r.unit_weight);
        if (Number.isNaN(w) || (w !== null && w < 0)) add(record.row, issue('unit_weight', 'bad-number', 'error'));
        if (r.temperature !== undefined && parseTemperature(r.temperature) === undefined) add(record.row, issue('temperature', 'bad-temperature', 'warning'));
        if (!Number.isNaN(w) && w !== null) weight += w * (Number.isNaN(qty) || qty === null ? 1 : qty);
    }
    weight = Math.round(weight * 1000) / 1000;
    if (ctx.capacityKg && weight > ctx.capacityKg) add(head.row, issue('unit_weight', 'over-capacity', 'warning', { weight, capacity: ctx.capacityKg }, { split: true }));

    // the same stop, date and items as an earlier order
    let duplicateOf = null;
    if (ctx.seen) {
        const signature = [
            normalizeName(v.dropoff_name) || normalizeName(v.dropoff_address),
            parseDate(v.date) ?? '',
            order.records
                .map((record) => `${normalizeName(record.values.item_name)}x${record.values.quantity ?? ''}`)
                .sort()
                .join('|'),
        ].join('#');
        if (ctx.seen.has(signature)) duplicateOf = ctx.seen.get(signature);
        else ctx.seen.set(signature, head.row);
    }

    const status = issues.some((i) => i.level === 'error') ? 'fix' : duplicateOf ? 'duplicate' : issues.length ? 'check' : 'ready';
    return { status, issues, weight, duplicateOf };
}

/** Split an over-capacity order into orders that each stay under the capacity (whole rows; a single heavy row stays alone). */
export function splitByCapacity(order, capacityKg) {
    const parts = [];
    let current = [];
    let load = 0;
    for (const record of order.records) {
        const w = (toNumber(record.values.unit_weight) || 0) * (toNumber(record.values.quantity) || 1);
        if (current.length && load + w > capacityKg) {
            parts.push(current);
            current = [];
            load = 0;
        }
        current.push(record);
        load += w;
    }
    if (current.length) parts.push(current);
    return parts.map((records, index) => ({ ...order, key: `${order.key}#${index + 1}`, records, splitPart: index + 1, splitOf: parts.length }));
}

export function summarize(results = []) {
    const count = (status) => results.filter((r) => r.status === status).length;
    return {
        total: results.length,
        ready: count('ready'),
        fix: count('fix'),
        check: count('check'),
        duplicate: count('duplicate'),
        weight: Math.round(results.reduce((sum, r) => sum + (r.weight || 0), 0) * 1000) / 1000,
        lines: results.reduce((sum, r) => sum + (r.order?.records?.length ?? 0), 0),
    };
}

/** Template rows (header + one example) for the Thai download. */
export function templateRows(lang = 'th') {
    const header = COLUMNS.map((column) => (lang === 'th' ? column.th : column.en));
    const example = [
        'PO-0001',
        '15/12/2569',
        '08:00',
        '12:00',
        'คลังสินค้า วังน้อย',
        'Big C บางนา',
        '1 หมู่ 1 ถ.บางนา-ตราด',
        'บางนาใต้',
        'บางนา',
        'กรุงเทพมหานคร',
        '10260',
        'คุณสมชาย',
        '0812345678',
        'น้ำดื่ม 600 มล.',
        '12',
        'แพ็ค',
        '7.5',
        'ปกติ',
        'ส่งหลังร้าน',
    ];
    return [header, example];
}
