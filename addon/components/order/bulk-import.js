import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { task } from 'ember-concurrency';
import { scheduleOnce } from '@ember/runloop';
import * as XLSX from 'xlsx';
import {
    COLUMNS,
    COLUMN_KEYS,
    autoMap,
    applySavedMapping,
    mappingToSave,
    missingRequired,
    findHeaderRow,
    toRecords,
    toNumber,
    parseDate,
    parseTime,
    parseTemperature,
    groupOrders,
    checkOrder,
    splitByCapacity,
    summarize,
    templateRows,
} from '../../utils/order-import-sheet';
import { savedPlaces } from '../../utils/order-history';

export const MAPPING_META_KEY = 'order_import_mapping';
const PAGE_SIZE = 50;

/**
 * Many orders from Excel (docs/order-entry/cc-order-entry.md §4; bulkorder.png):
 * อัปโหลดไฟล์ → จับคู่คอลัมน์ → ตรวจและแก้ → สร้างออเดอร์. The file is read in the browser (SheetJS); nothing is sent
 * until "สร้าง N ออเดอร์", which creates the ready orders one by one through the normal order API.
 * A customer's column mapping is remembered in that customer's meta JSON (existing column).
 *
 * @customer, @orderConfig, @pickup (optional): start values, e.g. from the order page.
 */
export default class OrderBulkImportComponent extends Component {
    @service store;
    @service intl;
    @service notifications;
    @service orderConfigActions;
    @service thaiAddress;
    @service customerOrderHistory;
    @service hostRouter;

    @tracked step = 'upload';
    @tracked customer = null;
    @tracked orderConfig = null;
    @tracked pickup = null;
    @tracked fileName = null;
    @tracked rows = [];
    @tracked headerRow = 0;
    @tracked mapping = {};
    @tracked rememberMapping = true;
    @tracked mappingSource = null; // 'saved' | 'auto'
    @tracked orders = []; // grouped orders, values editable
    @tracked accepted = new Set(); // order keys whose warnings were accepted
    @tracked created = new Map(); // order key -> created order public id
    @tracked failed = new Map(); // order key -> message
    @tracked filter = 'all';
    @tracked page = 1;
    @tracked editing = null; // { row, field }
    @tracked skipDuplicates = true;
    @tracked capacityKg = '';
    @tracked readError = null;
    @tracked focusRow = null;

    constructor() {
        super(...arguments);
        this.orderConfigActions.loadAll.perform();
        this.thaiAddress.load();
        // carried over from the order page: the customer, order type and pickup already chosen there
        this.orderConfig = this.args.orderConfig ?? null;
        this.pickup = this.args.pickup ?? null;
        if (this.args.customer) this.selectCustomer(this.args.customer);
    }

    /* ── step 1: upload ─────────────────────────────────────────────────── */

    get steps() {
        const order = ['upload', 'map', 'review', 'create'];
        const current = order.indexOf(this.step === 'done' ? 'create' : this.step);
        return order.map((key, index) => ({ key, number: index + 1, label: this.intl.t(`order-entry.import.steps.${key}`), active: index === current, done: index < current }));
    }

    get orderConfigOptions() {
        const configs = this.orderConfigActions.loadAll.lastSuccessful?.value ?? this.store.peekAll('order-config');
        return (configs?.toArray?.() ?? [...(configs ?? [])]).map((config) => ({ value: config.id, label: config.name, config }));
    }

    get canRead() {
        return Boolean(this.orderConfig && this.pickup);
    }

    @action selectCustomer(customer) {
        this.customer = customer;
        this.customerOrderHistory.load.perform(customer?.id ?? null);
    }

    @action selectOrderConfig(id, option) {
        this.orderConfig = option?.config ?? null;
    }

    @action selectPickup(place) {
        this.pickup = place;
    }

    @action downloadTemplate() {
        const sheet = XLSX.utils.aoa_to_sheet(templateRows(this.intl.primaryLocale?.startsWith('th') ? 'th' : 'en'));
        sheet['!cols'] = COLUMNS.map((column) => ({ wch: Math.max(12, column.th.length + 4) }));
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, sheet, 'orders');
        XLSX.writeFile(book, 'order-import-template.xlsx');
    }

    @action async readFile(event) {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        this.readError = null;
        try {
            const buffer = await file.arrayBuffer();
            const book = XLSX.read(buffer, { type: 'array', cellDates: false });
            const sheet = book.Sheets[book.SheetNames[0]];
            const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '', blankrows: true });
            this.loadRows(rows, file.name);
        } catch {
            this.readError = this.intl.t('order-entry.import.read-error');
        }
    }

    /** rows: arrays from the sheet (also used by tests) */
    @action async loadRows(rows, fileName = null) {
        this.rows = rows;
        this.fileName = fileName;
        this.headerRow = findHeaderRow(rows);
        const headers = rows[this.headerRow] ?? [];
        const saved = (await this.#savedMappingFor(this.customer)) ?? null;
        const fromSaved = saved ? applySavedMapping(headers, saved) : {};
        if (Object.keys(fromSaved).length) {
            this.mapping = { ...autoMap(headers), ...fromSaved };
            this.mappingSource = 'saved';
        } else {
            this.mapping = autoMap(headers);
            this.mappingSource = 'auto';
        }
        this.step = 'map';
    }

    /* ── step 2: map columns ────────────────────────────────────────────── */

    get headers() {
        return this.rows[this.headerRow] ?? [];
    }

    get columnOptions() {
        return [
            { value: '', label: this.intl.t('order-entry.import.ignore') },
            ...COLUMNS.map((column) => ({ value: column.key, label: this.intl.primaryLocale?.startsWith('th') ? column.th : column.en })),
        ];
    }

    get mappingRows() {
        const sample = this.rows.slice(this.headerRow + 1).find((row) => row?.some((cell) => String(cell ?? '').trim())) ?? [];
        return this.headers.map((header, index) => ({
            index,
            header: String(header ?? '').trim() || this.intl.t('order-entry.import.column-n', { n: index + 1 }),
            sample: sample[index] ?? '',
            key: this.mapping[index] ?? '',
        }));
    }

    get missingColumns() {
        return missingRequired(this.mapping).map((key) => this.intl.t(`order-entry.import.col.${key}`));
    }

    get dataRowCount() {
        return toRecords(this.rows, this.headerRow, this.mapping).length;
    }

    @action setMapping(index, key) {
        const mapping = { ...this.mapping };
        // a field maps from one column only
        for (const [i, k] of Object.entries(mapping)) if (key && k === key) delete mapping[i];
        if (key) mapping[index] = key;
        else delete mapping[index];
        this.mapping = mapping;
    }

    @action toggleRemember(event) {
        this.rememberMapping = event.target.checked;
    }

    @action back() {
        this.step = this.step === 'review' ? 'map' : 'upload';
    }

    @action async toReview() {
        if (this.missingColumns.length) return;
        const records = toRecords(this.rows, this.headerRow, this.mapping);
        this.orders = groupOrders(records).map((order) => ({ ...order, placeId: null, pickupId: null }));
        this.accepted = new Set();
        this.created = new Map();
        this.failed = new Map();
        this.filter = 'all';
        this.page = 1;
        this.step = 'review';
        if (this.customer && this.rememberMapping) this.saveMapping.perform();
    }

    /* ── step 3: review and fix ─────────────────────────────────────────── */

    get places() {
        const history = this.customerOrderHistory;
        if (!this.customer || history.customerId !== this.customer.id) return [];
        return savedPlaces(history.orders, 200).map((saved) => saved.place);
    }

    get results() {
        const seen = new Map();
        const capacityKg = toNumber(this.capacityKg) || null;
        return this.orders.map((order) => {
            const check = checkOrder(order, { thaiAddress: this.thaiAddress, places: this.places, capacityKg, seen });
            let status = check.status;
            if (this.created.has(order.key)) status = 'created';
            else if (status === 'check' && this.accepted.has(order.key)) status = 'ready';
            else if (status === 'duplicate' && !this.skipDuplicates) status = 'ready';
            return { order, ...check, status, failed: this.failed.get(order.key) ?? null };
        });
    }

    get summary() {
        return summarize(this.results);
    }

    get filters() {
        const s = this.summary;
        const created = this.results.filter((r) => r.status === 'created').length;
        return [
            { key: 'all', count: s.total },
            { key: 'ready', count: s.ready },
            { key: 'fix', count: s.fix },
            { key: 'check', count: s.check },
            { key: 'duplicate', count: s.duplicate },
            ...(created ? [{ key: 'created', count: created }] : []),
        ].map((f) => ({ ...f, label: this.intl.t(`order-entry.import.status.${f.key}`), active: f.key === this.filter }));
    }

    /** one line per sheet row, with its order's status and the row's own issues */
    get lines() {
        const lines = [];
        for (const result of this.results) {
            if (this.filter !== 'all' && result.status !== this.filter) continue;
            result.order.records.forEach((record, index) => {
                const issues = result.issues.filter((i) => i.row === record.row);
                const byField = {};
                for (const i of issues) byField[i.field] = { ...i, text: this.intl.t(`order-entry.import.issue.${i.code}`, i.params), fixLabel: this.#fixLabel(i) };
                lines.push({ record, result, first: index === 0, orderKey: result.order.key, issues: byField, issueCount: issues.length, focused: this.focusRow === record.row });
            });
        }
        return lines;
    }

    get view() {
        const pages = Math.max(1, Math.ceil(this.lines.length / PAGE_SIZE));
        const page = Math.min(this.page, pages);
        return { lines: this.lines.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), page, pages, prev: Math.max(1, page - 1), next: Math.min(pages, page + 1) };
    }

    get reviewColumns() {
        const mapped = new Set(Object.values(this.mapping));
        return COLUMN_KEYS.filter((key) => mapped.has(key) && key !== 'reference').map((key) => ({ key, label: this.intl.t(`order-entry.import.col.${key}`) }));
    }

    get createCount() {
        return this.results.filter((r) => r.status === 'ready').length;
    }

    get leftoverCount() {
        return this.results.filter((r) => !['ready', 'created'].includes(r.status)).length;
    }

    #fixLabel(i) {
        if (!i.fix) return null;
        if (i.fix.split) return this.intl.t('order-entry.import.fix.split');
        if (i.fix.placeId) return this.intl.t('order-entry.import.fix.use-place', { name: i.params.name });
        if (i.fix.also) return this.intl.t('order-entry.import.fix.window', { from: i.fix.value, to: i.fix.also.value });
        return this.intl.t('order-entry.import.fix.set', { value: i.fix.value });
    }

    @action setFilter(key) {
        this.filter = key;
        this.page = 1;
    }

    @action setPage(page) {
        this.page = page;
    }

    @action startEdit(row, field) {
        this.editing = { row, field };
    }

    @action focusEditor(element) {
        element.focus();
        element.select?.();
    }

    @action onEditKeydown(row, field, event) {
        if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault();
            this.setValue(row, field, event.target.value);
        } else if (event.key === 'Escape') {
            event.preventDefault();
            this.editing = null;
        }
    }

    @action onEditBlur(row, field, event) {
        if (this.editing?.row === row && this.editing?.field === field) this.setValue(row, field, event.target.value);
    }

    @action setValue(row, field, value) {
        this.editing = null;
        this.orders = this.orders.map((order) => {
            if (!order.records.some((r) => r.row === row)) return order;
            return { ...order, records: order.records.map((r) => (r.row === row ? { ...r, values: { ...r.values, [field]: value } } : r)) };
        });
    }

    @action applyFix(orderKey, row, issue) {
        const fix = issue.fix;
        if (!fix) return;
        if (fix.split) return this.splitOrder(orderKey);
        if (fix.placeId) {
            this.orders = this.orders.map((order) => (order.key === orderKey ? { ...order, placeId: fix.placeId } : order));
            return;
        }
        this.setValue(row, fix.field, fix.value);
        if (fix.also) this.setValue(row, fix.also.field, fix.also.value);
    }

    @action splitOrder(orderKey) {
        const capacity = toNumber(this.capacityKg);
        if (!capacity) return;
        this.orders = this.orders.flatMap((order) => (order.key === orderKey ? splitByCapacity(order, capacity) : [order]));
    }

    @action acceptOrder(orderKey) {
        this.accepted = new Set([...this.accepted, orderKey]);
    }

    /** "ถัดไป": the next row with a problem after the focused one (wraps), on its page */
    @action nextProblem() {
        const problems = this.lines.filter((line) => line.issueCount);
        if (!problems.length) return;
        const after = problems.find((line) => line.record.row > (this.focusRow ?? 0)) ?? problems[0];
        this.focusRow = after.record.row;
        this.page = Math.floor(this.lines.indexOf(after) / PAGE_SIZE) + 1;
        scheduleOnce('afterRender', this, this.#scrollToFocus);
    }

    #scrollToFocus() {
        document.querySelector(`[data-import-row="${this.focusRow}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }

    @action toggleSkipDuplicates(event) {
        this.skipDuplicates = event.target.checked;
    }

    @action setCapacity(event) {
        this.capacityKg = event.target.value;
    }

    /** rows not created, back to Excel with the reason in the last column */
    @action downloadLeftovers() {
        const header = [...this.headers.map((h) => String(h ?? '')), this.intl.t('order-entry.import.reason')];
        const out = [header];
        for (const result of this.results) {
            if (['ready', 'created'].includes(result.status)) continue;
            for (const record of result.order.records) {
                const original = [...(this.rows[record.row - 1] ?? [])];
                for (const [index, key] of Object.entries(this.mapping)) original[index] = record.values[key] ?? original[index];
                const reasons = result.issues.filter((i) => i.row === record.row).map((i) => this.intl.t(`order-entry.import.issue.${i.code}`, i.params));
                if (result.status === 'duplicate') reasons.push(this.intl.t('order-entry.import.status.duplicate-of', { row: result.duplicateOf }));
                if (result.failed) reasons.push(result.failed);
                out.push([...this.headers.map((_, i) => original[i] ?? ''), reasons.join(' · ')]);
            }
        }
        const book = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(out), 'to-fix');
        XLSX.writeFile(book, `${(this.fileName ?? 'orders').replace(/\.[^.]+$/, '')}-to-fix.xlsx`);
    }

    /* ── step 4: create ─────────────────────────────────────────────────── */

    @task *createOrders() {
        const ready = this.results.filter((r) => r.status === 'ready');
        let done = 0;
        for (const result of ready) {
            try {
                const order = this.#buildOrder(result.order);
                yield order.save();
                this.created = new Map([...this.created, [result.order.key, order.public_id ?? order.id]]);
                const failed = new Map(this.failed);
                failed.delete(result.order.key);
                this.failed = failed;
                done++;
            } catch (error) {
                const message = error?.errors?.[0]?.detail ?? error?.errors?.[0] ?? error?.message ?? this.intl.t('order-entry.import.create-failed');
                this.failed = new Map([...this.failed, [result.order.key, String(message)]]);
            }
        }
        this.step = 'done';
        if (done) this.notifications.success(this.intl.t('order-entry.import.created', { count: done }));
        if (this.failed.size) this.notifications.warning(this.intl.t('order-entry.import.some-failed', { count: this.failed.size }));
    }

    @action openOrders() {
        this.hostRouter.transitionTo('console.fleet-ops.operations.orders.index');
    }

    #buildOrder(group) {
        const head = group.records[0].values;
        const payload = this.store.createRecord('payload', { type: this.orderConfig.key });
        const savedPlace = group.placeId ? this.places.find((place) => place.id === group.placeId) : null;
        const pickupMatch = head.pickup_name ? this.places.find((place) => place.name && place.name.trim() === String(head.pickup_name).trim()) : null;
        const dropoff =
            savedPlace ??
            this.store.createRecord('place', {
                name: head.dropoff_name || head.dropoff_address,
                street1: head.dropoff_address || head.dropoff_name,
                neighborhood: head.dropoff_tambon || null,
                city: head.dropoff_amphoe || null,
                province: head.dropoff_province || null,
                postal_code: head.dropoff_postcode ? String(head.dropoff_postcode).replace(/\s/g, '') : null,
                phone: head.contact_phone ? String(head.contact_phone) : null,
                country: 'TH',
                meta: head.contact_name ? { contact_name: head.contact_name } : {},
            });
        payload.setProperties({ pickup: pickupMatch ?? this.pickup, dropoff });
        for (const record of group.records) {
            const v = record.values;
            const quantity = toNumber(v.quantity) ?? 1;
            const unitWeight = toNumber(v.unit_weight);
            const attrs = {
                type: 'entity',
                name: String(v.item_name ?? '').trim(),
                meta: { quantity, unit: v.unit || null, unit_weight: unitWeight, temperature: parseTemperature(v.temperature) ?? null, import_row: record.row },
            };
            if (unitWeight !== null && !Number.isNaN(unitWeight)) {
                attrs.weight = String(Math.round(quantity * unitWeight * 1000) / 1000);
                attrs.weight_unit = 'kg';
            }
            payload.entities.pushObject(this.store.createRecord('entity', attrs));
        }
        const date = parseDate(head.date);
        const from = parseTime(head.time_from);
        const to = parseTime(head.time_to);
        const at = (time) => (date && time ? new Date(`${date}T${time}:00`) : null);
        return this.store.createRecord('order', {
            order_config_uuid: this.orderConfig.id,
            order_config: this.orderConfig,
            type: this.orderConfig.key,
            customer: this.customer ?? undefined,
            customer_uuid: this.customer?.id ?? null,
            customer_type: this.customer?.customer_type ? `fleet-ops:${this.customer.customer_type}` : null,
            internal_id: group.reference ?? null,
            notes: head.notes || null,
            scheduled_at: date ? new Date(`${date}T${from ?? '08:00'}:00`) : null,
            time_window_start: at(from),
            time_window_end: at(to),
            meta: { import_file: this.fileName, import_rows: group.records.map((r) => r.row) },
            payload,
        });
    }

    /* ── remembered mapping (customer meta JSON) ────────────────────────── */

    async #customerRecord(customer) {
        if (!customer?.id) return null;
        const type = customer.customer_type === 'vendor' ? 'vendor' : 'contact';
        return this.store.peekRecord(type, customer.id) ?? (await this.store.findRecord(type, customer.id).catch(() => null));
    }

    async #savedMappingFor(customer) {
        const record = await this.#customerRecord(customer);
        const saved = record?.meta?.[MAPPING_META_KEY];
        return saved && typeof saved === 'object' ? saved : null;
    }

    @task *saveMapping() {
        try {
            const record = yield this.#customerRecord(this.customer);
            if (!record) return;
            const next = mappingToSave(this.headers, this.mapping);
            const meta = record.meta && typeof record.meta === 'object' ? record.meta : {};
            if (JSON.stringify(meta[MAPPING_META_KEY]) === JSON.stringify(next)) return;
            record.set('meta', { ...meta, [MAPPING_META_KEY]: next });
            yield record.save();
        } catch {
            this.notifications.warning(this.intl.t('order-entry.import.mapping-not-saved'));
        }
    }
}
