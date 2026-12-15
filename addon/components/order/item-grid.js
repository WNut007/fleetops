import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { guidFor } from '@ember/object/internals';
import { later, next, scheduleOnce } from '@ember/runloop';
import {
    PAGE_SIZES,
    DEFAULT_PAGE_SIZE,
    SUGGEST_EXCEL_OVER,
    UNITS,
    TEMPERATURES,
    EDIT_FIELDS,
    getMeta,
    toNumber,
    quantityOf,
    unitWeightOf,
    lineWeightKg,
    weightAttrs,
    totals,
    sortRows,
    filterRows,
    paginate,
    UndoStack,
} from '../../utils/item-grid';
import { itemSuggestions, matchSuggestions } from '../../utils/order-history';
import { getOwner } from '@ember/application';
import { floatLayer } from './item-grid/combo';

const TOAST_MS = 10000;
const FLASH_MS = 1200;
const SORT_COLUMNS = ['item', 'quantity', 'unit', 'unit-weight', 'weight', 'stop', 'temperature'];
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function blankDraft(keep = {}) {
    return { name: '', quantity: '1', unit: keep.unit ?? UNITS[0], unit_weight: '', destination: keep.destination ?? null, temperature: keep.temperature ?? null };
}

/**
 * Item grid for the order entry page (docs/order-entry/cc-order-entry.md §3; entry-row.gif, edit-row.gif, combo.png).
 * Entry row pinned on top of every page; newest first while typing there, line order otherwise; inline and bulk edit;
 * undo (Ctrl/⌘+Z and a 10 s toast) for every change; choice cells; paging 50/100/200.
 *
 * @resource the order (payload.entities is edited in place); @onAddStop opens the route section.
 */
export default class OrderItemGridComponent extends Component {
    @service store;
    @service intl;
    @service orderCreation;
    @service customerOrderHistory;

    @tracked mode = 'line';
    @tracked page = 1;
    @tracked pageSize = DEFAULT_PAGE_SIZE;
    @tracked query = '';
    @tracked selected = new Set();
    @tracked editing = null; // { key, field }: the open row and the cell that has the focus
    @tracked dragging = null;
    @tracked dropBefore = null;
    @tracked sorted = null; // { column, ascending }
    blankKey = null; // the row "+ เพิ่มแถว" just added, until it is closed
    @tracked edited = new Set(); // `${key}:${field}`
    @tracked flashKey = null;
    @tracked toast = null; // { label }
    @tracked draft = blankDraft();
    @tracked undoCount = 0;
    @tracked suggestOpen = false;
    @tracked suggestIndex = -1;
    @tracked confirmingDelete = false;
    lastToggled = null; // row key of the last checkbox click (Shift+click selects the range from it)

    undoStack = new UndoStack();
    element = null;
    #toastTimer = null;
    #flashTimer = null;

    willDestroy() {
        super.willDestroy(...arguments);
        document.removeEventListener('pointerdown', this.onDocumentPointer, true);
        document.removeEventListener('click', this.onDocumentClick, true);
        clearTimeout(this.#toastTimer);
        clearTimeout(this.#flashTimer);
    }

    /* ── data ───────────────────────────────────────────────────────────── */

    get entities() {
        return this.args.resource?.payload?.entities ?? [];
    }

    get rows() {
        return this.entities.map((entity, index) => {
            const meta = getMeta(entity);
            const key = guidFor(entity);
            return {
                entity,
                key,
                line: index + 1,
                quantity: quantityOf(entity),
                unit: meta.unit ?? null,
                unitWeight: unitWeightOf(entity),
                weight: lineWeightKg(entity),
                destination: entity.destination_uuid ?? meta.destination_key ?? null,
                temperature: meta.temperature ?? null,
                selected: this.selected.has(key),
                flash: this.flashKey === key,
                editingField: this.editing?.key === key ? this.editing.field : null,
                dragging: this.dragging === key,
                dropBefore: this.dropBefore === key,
                editedName: this.edited.has(`${key}:name`),
                editedQuantity: this.edited.has(`${key}:quantity`),
                editedUnit: this.edited.has(`${key}:unit`),
                editedUnitWeight: this.edited.has(`${key}:unit_weight`),
                editedDestination: this.edited.has(`${key}:destination`),
                editedTemperature: this.edited.has(`${key}:temperature`),
            };
        });
    }

    get filteredRows() {
        return sortRows(filterRows(this.rows, this.query), this.mode);
    }

    get view() {
        return paginate(this.filteredRows, this.page, this.pageSize);
    }

    get totals() {
        return totals(this.entities);
    }

    get editedCount() {
        return this.edited.size;
    }

    get selectedCount() {
        return this.selected.size;
    }

    get allOnPageSelected() {
        const rows = this.view.rows;
        return rows.length > 0 && rows.every((row) => this.selected.has(row.key));
    }

    /** offer "เลือกทั้งหมด N รายการ" when the whole page is ticked and more rows exist on other pages */
    get offerSelectAll() {
        return this.allOnPageSelected && this.filteredRows.length > this.view.rows.length && this.selected.size < this.filteredRows.length;
    }

    get prevPage() {
        return Math.max(1, this.view.page - 1);
    }

    get nextPage() {
        return Math.min(this.view.pages, this.view.page + 1);
    }

    /** the customer's earlier items matching the entry name ("สั่งบ่อย" when ordered 3+ times) */
    get suggestions() {
        if (!this.suggestOpen) return [];
        const customerId = this.args.resource?.customer?.id ?? null;
        const history = this.customerOrderHistory;
        if (!customerId || history?.customerId !== customerId) return [];
        return matchSuggestions(itemSuggestions(history.orders), this.draft.name).map((item, index) => ({ ...item, active: index === this.suggestIndex }));
    }

    get suggestExcel() {
        return this.entities.length > SUGGEST_EXCEL_OVER;
    }

    get pageSizeOptions() {
        return PAGE_SIZES.map((size) => ({ value: size, label: this.intl.t('order-entry.grid.per-page', { count: size }) }));
    }

    get unitOptions() {
        return UNITS.map((unit) => ({ value: unit, label: unit, group: this.intl.t('order-entry.grid.common-units') }));
    }

    get temperatureOptions() {
        return TEMPERATURES.map((t) => ({ value: t.value, label: this.intl.t(`order-entry.grid.temperature.${t.value}`), color: t.color }));
    }

    /** drop-off stops with their pin letter, time window and item count (pickup is not a destination) */
    get stopOptions() {
        const payload = this.args.resource?.payload;
        if (!payload) return [];
        const waypoints = payload.waypoints ?? [];
        const stops = waypoints.length ? waypoints.map((waypoint, index) => ({ place: waypoint.place ?? waypoint, index })) : payload.dropoff ? [{ place: payload.dropoff, index: 1 }] : [];
        const counts = new Map();
        for (const entity of this.entities) {
            const key = entity.destination_uuid ?? getMeta(entity).destination_key;
            if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        return stops.map(({ place, index }) => {
            const value = place?.id ?? `stop-${index}`;
            const window = [place?.meta?.time_from, place?.meta?.time_to].filter(Boolean).join('–');
            const count = counts.get(value) ?? 0;
            return {
                value,
                pin: LETTERS[index] ?? '?',
                label: place?.name || place?.address || place?.street1 || this.intl.t('order-entry.grid.unnamed-stop'),
                sub: [window, this.intl.t('order-entry.grid.items-count', { count })].filter(Boolean).join(' · '),
            };
        });
    }

    /** bar menu "เปลี่ยนจุดส่ง": the stops under "ย้ายไปจุดส่ง", then "ไม่ระบุจุดส่ง" */
    get bulkStopOptions() {
        const group = this.intl.t('order-entry.grid.move-to-stop');
        const stops = this.stopOptions.map((option) => ({ ...option, sub: null, group }));
        return [...stops, { value: null, label: this.intl.t('order-entry.grid.no-stop'), icon: 'x-circle', divider: stops.length > 0, muted: true }];
    }

    get bulkTemperatureOptions() {
        const group = this.intl.t('order-entry.grid.set-temperature');
        return this.temperatureOptions.map((option) => ({ ...option, group }));
    }

    /** header checkbox: all / some (indeterminate) / none of the page's rows */
    get pageSelection() {
        const rows = this.view.rows;
        const count = rows.filter((row) => this.selected.has(row.key)).length;
        return count === 0 ? 'none' : count === rows.length ? 'all' : 'some';
    }

    @action syncPageCheckbox(element) {
        const state = this.pageSelection;
        element.indeterminate = state === 'some';
        element.checked = state === 'all';
    }

    get addStopFooter() {
        return this.args.onAddStop ? { label: this.intl.t('order-entry.grid.add-stop'), onClick: this.args.onAddStop } : null;
    }

    /* ── helpers ────────────────────────────────────────────────────────── */

    #entityByKey(key) {
        return this.entities.find((entity) => guidFor(entity) === key) ?? null;
    }

    #setAttrs(entity, attrs) {
        if (typeof entity.setProperties === 'function') entity.setProperties(attrs);
        else Object.assign(entity, attrs);
    }

    #snapshot(entity) {
        return { meta: { ...getMeta(entity) }, name: entity.name, weight: entity.weight, weight_unit: entity.weight_unit, destination_uuid: entity.destination_uuid ?? null };
    }

    /** attributes for one field change (meta fields keep the line weight in step) */
    #attrsFor(entity, field, value) {
        switch (field) {
            case 'name':
                return { name: value };
            case 'quantity':
                return weightAttrs(entity, { quantity: toNumber(value) ?? 1 });
            case 'unit_weight':
                return weightAttrs(entity, { unit_weight: toNumber(value) });
            case 'unit':
                return { meta: { ...getMeta(entity), unit: value } };
            case 'temperature':
                return { meta: { ...getMeta(entity), temperature: value } };
            case 'destination':
                return String(value ?? '').startsWith('stop-')
                    ? { destination_uuid: null, meta: { ...getMeta(entity), destination_key: value } }
                    : { destination_uuid: value, meta: { ...getMeta(entity), destination_key: undefined } };
            default:
                return { [field]: value };
        }
    }

    #record(label, undo) {
        this.undoStack.push({ label, undo });
        this.undoCount = this.undoStack.size;
        this.#showToast(label);
    }

    /* native timers: the toast and the highlight are display only and must not hold up "settled" waits */
    #showToast(label) {
        clearTimeout(this.#toastTimer);
        this.toast = { label };
        this.#toastTimer = setTimeout(() => {
            if (!this.isDestroying) this.toast = null;
        }, TOAST_MS);
    }

    #flash(key) {
        clearTimeout(this.#flashTimer);
        this.flashKey = key;
        this.#flashTimer = setTimeout(() => {
            if (!this.isDestroying) this.flashKey = null;
        }, FLASH_MS);
    }

    #changed(reason) {
        this.orderCreation?.requestServiceQuoteRefresh?.(reason, this.args.resource);
    }

    #insertAt(index, entity) {
        const list = this.entities;
        if (typeof list.insertAt === 'function') list.insertAt(Math.min(index, list.length), entity);
        else list.splice(index, 0, entity);
    }

    #remove(entity) {
        const list = this.entities;
        if (typeof list.removeObject === 'function') list.removeObject(entity);
        else list.splice(list.indexOf(entity), 1);
    }

    #push(entity) {
        const list = this.entities;
        if (typeof list.pushObject === 'function') list.pushObject(entity);
        else list.push(entity);
    }

    #newEntity(attrs) {
        return this.store.createRecord('entity', { type: 'entity', ...attrs });
    }

    /* ── entry row ──────────────────────────────────────────────────────── */

    @action registerElement(element) {
        this.element = element;
        document.addEventListener('pointerdown', this.onDocumentPointer, true);
        document.addEventListener('click', this.onDocumentClick, true);
    }

    /** with rows selected, a press on empty space (not a row, a control, the bar, a list or the toast) clears it */
    @action onDocumentPointer(event) {
        if (!this.selected.size) return;
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest('tr.ig-row, .ig-actionbar, .ig-float, .ig-toast, button, a, input, select, textarea, label, [role="option"], [role="menu"], .flb--modal')) return;
        this.clearSelection();
    }

    suggestAnchor = null;

    @action registerSuggestAnchor(element) {
        this.suggestAnchor = element;
    }

    /** the shared top layer the suggestions open in (as the choice cells) */
    get floatLayer() {
        return floatLayer(getOwner(this));
    }

    @action onEntryFocus() {
        if (this.mode !== 'newest') this.mode = 'newest';
        if (this.page !== 1) this.page = 1;
    }

    /** leaving the grid (collapse, another section, maximise exit) puts rows back in line order */
    @action onGridFocusOut(event) {
        const root = event.currentTarget;
        if (event.relatedTarget && root.contains(event.relatedTarget)) return;
        later(
            this,
            () => {
                if (!this.isDestroying && !root.contains(document.activeElement)) this.mode = 'line';
            },
            0
        );
    }

    @action setDraft(field, eventOrValue) {
        const value = eventOrValue?.target ? eventOrValue.target.value : eventOrValue;
        this.draft = { ...this.draft, [field]: value };
    }

    /* focus can move while the form renders (a re-render moves or focuses an element): the list state changes in
       the next loop, never inside a render that already read it */
    @action onNameFocus() {
        next(this, this.#openSuggestions);
    }

    #openSuggestions() {
        if (this.isDestroying) return;
        this.onEntryFocus();
        this.suggestOpen = true;
        this.suggestIndex = -1;
    }

    @action onNameBlur() {
        next(this, this.#closeSuggestions);
    }

    #closeSuggestions() {
        if (!this.isDestroying && this.suggestOpen) this.suggestOpen = false;
    }

    @action onNameInput(event) {
        this.setDraft('name', event);
        this.suggestOpen = true;
        this.suggestIndex = -1;
    }

    @action onNameKeydown(event) {
        const list = this.suggestions;
        if (list.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            // cycle: none (-1) → first … last → none
            const next = this.suggestIndex + step;
            this.suggestIndex = next >= list.length ? -1 : next < -1 ? list.length - 1 : next;
            return;
        }
        if (event.key === 'Enter' && this.suggestIndex >= 0 && list[this.suggestIndex]) {
            event.preventDefault();
            return this.applySuggestion(list[this.suggestIndex]);
        }
        if (event.key === 'Escape' && this.suggestOpen && list.length) {
            event.preventDefault();
            event.stopPropagation();
            this.suggestOpen = false;
            return;
        }
        this.onEntryKeydown(event);
    }

    /** a click on a suggestion must not blur the name box first */
    @action keepFocus(event) {
        event.preventDefault();
    }

    /** fill the entry row from an earlier item; focus goes to the quantity */
    @action applySuggestion(item) {
        this.draft = { ...this.draft, name: item.name, unit: item.unit ?? this.draft.unit, unit_weight: item.unitWeight === null ? this.draft.unit_weight : String(item.unitWeight) };
        this.suggestOpen = false;
        this.suggestIndex = -1;
        scheduleOnce('afterRender', this, this.#focusQuantity);
    }

    #focusQuantity() {
        const input = this.element?.querySelector('[data-test-item-grid-entry-quantity]');
        input?.focus();
        input?.select?.();
    }

    @action onEntryKeydown(event) {
        if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            this.addFromDraft();
        } else if (event.key === 'Escape' && this.draft.name) {
            event.preventDefault();
            event.stopPropagation();
            this.draft = blankDraft(this.draft);
        }
    }

    @action addFromDraft() {
        const draft = this.draft;
        if (!String(draft.name ?? '').trim()) return this.focusEntry();
        const quantity = toNumber(draft.quantity) ?? 1;
        const unitWeight = toNumber(draft.unit_weight);
        const meta = { quantity, unit: draft.unit, unit_weight: unitWeight, temperature: draft.temperature };
        const attrs = { name: draft.name.trim(), meta };
        if (unitWeight !== null) {
            attrs.weight = String(Math.round(quantity * unitWeight * 1000) / 1000);
            attrs.weight_unit = 'kg';
        }
        const entity = this.#newEntity(attrs);
        if (draft.destination) this.#setAttrs(entity, this.#attrsFor(entity, 'destination', draft.destination));
        this.#push(entity);
        const key = guidFor(entity);
        this.mode = 'newest';
        this.page = 1;
        this.#flash(key);
        this.#record(this.intl.t('order-entry.grid.undo-added', { name: attrs.name }), () => {
            this.#remove(entity);
            if (entity.isNew && typeof entity.unloadRecord === 'function') entity.unloadRecord();
        });
        this.draft = blankDraft(draft);
        this.#changed('entity.added');
        this.focusEntry();
    }

    @action focusEntry() {
        scheduleOnce('afterRender', this, this.#focusEntryNow);
    }

    #focusEntryNow() {
        this.element?.querySelector('[data-item-grid-entry-name]')?.focus();
    }

    /* ── inline edit ────────────────────────────────────────────────────── */

    /** QMS: the row opens with every field, one row at a time */
    @action startEdit(key, field) {
        if (this.editing && this.editing.key !== key) this.closeRow();
        this.editing = { key, field };
    }

    /** a click anywhere on a row opens it; its own controls keep their click */
    @action onRowClick(key, event) {
        if (this.editing?.key === key || event.target.closest('button, input, a, label')) return;
        this.startEdit(key, 'name');
    }

    /** a click outside the open row closes it, before the click does its own work (a save button) */
    @action onDocumentClick(event) {
        const { target } = event;
        if (!this.editing || !(target instanceof Element)) return;
        if (target.closest('[data-ig-row]')?.dataset.igRow === this.editing.key || target.closest('.ig-float, .flb--modal')) return;
        this.closeRow();
    }

    /** what is being typed counts; a new row left without a name is dropped */
    @action closeRow() {
        const key = this.editing?.key;
        if (!key) return;
        const active = document.activeElement;
        if (active?.closest?.('[data-ig-row]')?.dataset.igRow === key) active.blur();
        this.editing = null;
        if (this.blankKey !== key) return;
        this.blankKey = null;
        const entity = this.#entityByKey(key);
        if (!entity) return;
        if (!String(entity.name ?? '').trim()) return this.#drop(entity);
        this.#record(this.intl.t('order-entry.grid.undo-added', { name: entity.name }), () => this.#drop(entity));
        this.#changed('entity.added');
    }

    #drop(entity) {
        this.#remove(entity);
        if (entity.isNew && typeof entity.unloadRecord === 'function') entity.unloadRecord();
    }

    /** "+ เพิ่มแถว": a row at the end, open */
    @action addRow() {
        this.closeRow();
        const entity = this.#newEntity({ name: '', meta: { quantity: 1, unit: UNITS[0] } });
        this.#push(entity);
        this.query = '';
        this.mode = 'line';
        this.page = Number.MAX_SAFE_INTEGER; // the last one
        this.blankKey = guidFor(entity);
        this.startEdit(this.blankKey, 'name');
    }

    /* ── order of the lines (saved) ─────────────────────────────────────── */

    /** dragging needs the real order on screen */
    get canDrag() {
        return this.mode === 'line' && !this.query;
    }

    get headers() {
        const { sorted } = this;
        const mark = (column) => {
            if (sorted?.column !== column) return { mark: '↕', aria: 'none' };
            return sorted.ascending ? { mark: '↑', aria: 'ascending', on: true } : { mark: '↓', aria: 'descending', on: true };
        };
        return Object.fromEntries(SORT_COLUMNS.map((column) => [column, mark(column)]));
    }

    #put(wanted) {
        wanted.forEach((entity, index) => {
            if (Array.from(this.entities)[index] === entity) return;
            this.#remove(entity);
            this.#insertAt(index, entity);
        });
    }

    #reorder(ordered) {
        const before = Array.from(this.entities);
        if (before.every((entity, index) => entity === ordered[index])) return;
        this.#put(ordered);
        this.#record(this.intl.t('order-entry.grid.undo-reordered'), () => {
            this.sorted = null;
            this.#put(before);
        });
    }

    /** QMS: a header sorts the lines themselves, Thai order and numbers by value */
    @action sortLines(column) {
        this.closeRow();
        const ascending = this.sorted?.column === column ? !this.sorted.ascending : true;
        const stops = new Map(this.stopOptions.map((option) => [option.value, option.label]));
        const read = {
            item: (row) => row.entity.name,
            quantity: (row) => row.quantity,
            unit: (row) => row.unit,
            'unit-weight': (row) => row.unitWeight,
            weight: (row) => row.weight,
            stop: (row) => stops.get(row.destination),
            temperature: (row) => TEMPERATURES.findIndex((option) => option.value === row.temperature),
        }[column];
        const value = (row) => String(read(row) ?? '');
        const rows = [...this.rows].sort((a, b) => value(a).localeCompare(value(b), 'th', { numeric: true }) * (ascending ? 1 : -1));
        this.#reorder(rows.map((row) => row.entity));
        this.sorted = { column, ascending };
        this.setMode('line');
    }

    @action onDragStart(key, event) {
        this.dragging = key;
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    }

    @action onDragEnd() {
        this.dragging = null;
        this.dropBefore = null;
    }

    @action onDragOver(key, event) {
        if (!this.dragging) return;
        event.preventDefault();
        if (this.dropBefore !== key) this.dropBefore = key;
    }

    /** the dragged line lands before the one it is dropped on */
    @action onDrop(key, event) {
        const moved = this.#entityByKey(this.dragging);
        const target = this.#entityByKey(key);
        if (!moved) return;
        event.preventDefault();
        this.onDragEnd();
        if (!target || moved === target) return;
        const list = Array.from(this.entities).filter((entity) => entity !== moved);
        list.splice(list.indexOf(target), 0, moved);
        this.closeRow();
        this.sorted = null;
        this.#reorder(list);
    }

    /* after render: focusing inside a render would blur the entry row / a choice cell while their state is read */
    @action focusEditor(element) {
        if (element.closest('[data-ig-field]')?.dataset.igField !== this.editing?.field) return;
        scheduleOnce('afterRender', this, this.#focusNow, element);
    }

    #focusNow(element) {
        if (!element.isConnected) return;
        element.focus({ preventScroll: true });
        element.select?.();
        element.scrollIntoView?.({ block: 'nearest' });
    }

    @action onEditKeydown(key, field, event) {
        if (event.key === 'Enter') {
            event.preventDefault();
            this.closeRow();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            event.target.value = this.#textOf(key, field); // what was typed in this cell is dropped
            this.closeRow();
        } else if (event.key === 'Tab') {
            event.preventDefault();
            this.moveEdit(key, field, event.shiftKey ? -1 : 1);
        }
    }

    @action onEditBlur(key, field, event) {
        const { value } = event.target;
        if (this.editing?.key === key && value !== this.#textOf(key, field)) this.setField(key, field, value);
    }

    #textOf(key, field) {
        const entity = this.#entityByKey(key);
        if (!entity) return '';
        return String((field === 'name' ? entity.name : field === 'quantity' ? quantityOf(entity) : unitWeightOf(entity)) ?? '');
    }

    /** Tab / Shift+Tab: next editable cell in the row; text cells open an editor, choice cells take focus */
    @action moveEdit(key, field, step) {
        const index = EDIT_FIELDS.indexOf(field) + step;
        const next = EDIT_FIELDS[index];
        if (!next) return;
        this.startEdit(key, next);
        scheduleOnce('afterRender', this, this.#focusCell, key, next);
    }

    #focusCell(key, field) {
        const cell = this.element?.querySelector(`[data-ig-row="${key}"] [data-ig-field="${field}"] :is(input, button)`);
        cell?.focus();
        cell?.select?.();
    }

    @action setField(key, field, value) {
        const entity = this.#entityByKey(key);
        if (!entity) return;
        const before = this.#snapshot(entity);
        const attrs = this.#attrsFor(entity, field, value);
        const same = Object.entries(attrs).every(([attr, v]) => JSON.stringify(attr === 'meta' ? before.meta : before[attr]) === JSON.stringify(v));
        if (same) return;
        this.#setAttrs(entity, attrs);
        const mark = `${key}:${field}`;
        const wasEdited = this.edited.has(mark);
        this.edited = new Set([...this.edited, mark]);
        this.#record(this.intl.t('order-entry.grid.undo-edited', { line: this.entities.indexOf(entity) + 1 }), () => {
            this.#setAttrs(entity, before);
            if (!wasEdited) {
                const next = new Set(this.edited);
                next.delete(mark);
                this.edited = next;
            }
        });
        this.#changed(`entity.${field}.changed`);
    }

    /* ── row actions ────────────────────────────────────────────────────── */

    @action deleteRow(key) {
        if (this.editing?.key === key) this.editing = null;
        if (this.blankKey === key) {
            this.blankKey = null;
            return this.#drop(this.#entityByKey(key));
        }
        this.#deleteKeys([key]);
    }

    @action duplicateRow(key) {
        this.#duplicateKeys([key]);
    }

    #deleteKeys(keys) {
        const removed = keys
            .map((key) => this.#entityByKey(key))
            .filter(Boolean)
            .map((entity) => ({ entity, index: this.entities.indexOf(entity) }))
            .sort((a, b) => a.index - b.index);
        if (!removed.length) return;
        for (const { entity } of removed) this.#remove(entity);
        const next = new Set(this.selected);
        keys.forEach((key) => next.delete(key));
        this.selected = next;
        const label =
            removed.length === 1 ? this.intl.t('order-entry.grid.undo-deleted-one', { line: removed[0].index + 1 }) : this.intl.t('order-entry.grid.undo-deleted', { count: removed.length });
        this.#record(label, () => {
            for (const { entity, index } of removed) this.#insertAt(index, entity);
        });
        this.#changed('entity.removed');
    }

    #duplicateKeys(keys) {
        const copies = keys
            .map((key) => this.#entityByKey(key))
            .filter(Boolean)
            .map((entity) => {
                const snap = this.#snapshot(entity);
                const copy = this.#newEntity({
                    name: snap.name,
                    weight: snap.weight,
                    weight_unit: snap.weight_unit,
                    destination_uuid: snap.destination_uuid,
                    sku: entity.sku,
                    meta: snap.meta,
                });
                this.#push(copy);
                return copy;
            });
        if (!copies.length) return;
        this.#record(this.intl.t('order-entry.grid.undo-duplicated', { count: copies.length }), () => {
            for (const copy of copies) {
                this.#remove(copy);
                if (copy.isNew && typeof copy.unloadRecord === 'function') copy.unloadRecord();
            }
        });
        this.#changed('entity.batch_added');
    }

    /* ── selection and bulk ─────────────────────────────────────────────── */

    /** a row checkbox; Shift+click sets every row between the last clicked one and this one (on the page shown) */
    @action toggleRow(key, event) {
        const next = new Set(this.selected);
        const on = !next.has(key);
        const keys = this.view.rows.map((row) => row.key);
        const from = event?.shiftKey && this.lastToggled ? keys.indexOf(this.lastToggled) : -1;
        const to = keys.indexOf(key);
        if (from >= 0 && to >= 0) {
            for (const k of keys.slice(Math.min(from, to), Math.max(from, to) + 1)) on ? next.add(k) : next.delete(k);
        } else {
            on ? next.add(key) : next.delete(key);
        }
        this.lastToggled = key;
        this.confirmingDelete = false;
        this.selected = next;
    }

    @action togglePage() {
        const keys = this.view.rows.map((row) => row.key);
        const next = new Set(this.selected);
        if (this.allOnPageSelected) keys.forEach((key) => next.delete(key));
        else keys.forEach((key) => next.add(key));
        this.selected = next;
    }

    @action selectAll() {
        this.selected = new Set(this.filteredRows.map((row) => row.key));
    }

    @action clearSelection() {
        if (this.selected.size) this.selected = new Set();
        if (this.confirmingDelete) this.confirmingDelete = false;
        this.lastToggled = null;
    }

    /** ลบ asks inside the bar first: "ลบ N รายการ? [ลบ] [ไม่]" */
    @action askDelete() {
        this.confirmingDelete = true;
    }

    @action cancelDelete() {
        this.confirmingDelete = false;
    }

    @action focusNo(element) {
        scheduleOnce('afterRender', this, this.#focusNow, element);
    }

    @action bulkSet(field, value) {
        const keys = [...this.selected];
        const changes = keys
            .map((key) => this.#entityByKey(key))
            .filter(Boolean)
            .map((entity) => ({ entity, key: guidFor(entity), before: this.#snapshot(entity) }));
        if (!changes.length) return;
        const before = new Set(this.edited);
        for (const { entity } of changes) this.#setAttrs(entity, this.#attrsFor(entity, field, value));
        this.edited = new Set([...this.edited, ...changes.map(({ key }) => `${key}:${field}`)]);
        this.#record(this.#bulkLabel(field, value, changes.length), () => {
            for (const { entity, before: snap } of changes) this.#setAttrs(entity, snap);
            this.edited = before;
        });
        this.#changed(`entity.${field}.changed`);
    }

    /** "ย้าย 2 รายการไป โกดัง ดอนเมือง 055" / "ไม่ระบุจุดส่ง 2 รายการ" / "ตั้งอุณหภูมิ 2 รายการเป็น แช่เย็น" */
    #bulkLabel(field, value, count) {
        if (field === 'destination') {
            const stop = this.stopOptions.find((option) => option.value === value);
            return stop ? this.intl.t('order-entry.grid.undo-moved', { count, stop: stop.label }) : this.intl.t('order-entry.grid.undo-unassigned', { count });
        }
        if (field === 'temperature') {
            const temperature = this.temperatureOptions.find((option) => option.value === value);
            if (temperature) return this.intl.t('order-entry.grid.undo-temperature', { count, label: temperature.label });
        }
        return this.intl.t('order-entry.grid.undo-bulk', { count });
    }

    @action bulkDuplicate() {
        this.#duplicateKeys([...this.selected]);
    }

    @action bulkDelete() {
        this.confirmingDelete = false;
        this.#deleteKeys([...this.selected]);
    }

    /* ── undo ───────────────────────────────────────────────────────────── */

    @action undo() {
        const step = this.undoStack.undo();
        this.undoCount = this.undoStack.size;
        clearTimeout(this.#toastTimer);
        this.toast = null;
        if (step) this.#changed('entity.undo');
        return step;
    }

    @action closeToast() {
        clearTimeout(this.#toastTimer);
        this.toast = null;
    }

    /** Ctrl/⌘+Z undoes the last grid change unless a text box is being typed in (native undo there) */
    @action onGridKeydown(event) {
        if (event.key === 'Escape' && this.selected.size && !event.defaultPrevented) {
            event.preventDefault();
            event.stopPropagation();
            return this.clearSelection();
        }
        if (!(event.ctrlKey || event.metaKey) || event.shiftKey || String(event.key).toLowerCase() !== 'z') return;
        const target = event.target;
        const typing = target && ['INPUT', 'TEXTAREA'].includes(target.tagName) && target.value;
        if (typing || !this.undoStack.size) return;
        event.preventDefault();
        event.stopPropagation();
        this.undo();
    }

    /* ── order, search, paging ──────────────────────────────────────────── */

    @action setMode(mode) {
        this.closeRow();
        this.mode = mode;
        this.page = 1;
    }

    @action toggleLineSort() {
        this.setMode(this.mode === 'line' ? 'newest' : 'line');
    }

    @action onSearch(event) {
        this.query = event.target.value;
        this.page = 1;
    }

    @action setPage(page) {
        this.page = page;
    }

    @action setPageSize(size) {
        this.pageSize = size;
        this.page = 1;
    }
}
