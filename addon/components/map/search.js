import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { htmlSafe } from '@ember/template';
import { task, timeout } from 'ember-concurrency';
import vehicleMotionState from '../../utils/vehicle-motion-state';
import highlightParts from '../../utils/highlight-parts';
import orderStatusDisplay, { STATUS_LABEL_PREFIX } from '../../utils/order-status-display';

const T = 'fleetops-ui.components.map.search';
export const SEARCH_DEBOUNCE_MS = 200;
export const MIN_QUERY_LENGTH = 2;
export const FILTERS = ['all', 'moving', 'parked', 'offline'];
const GROUPS = [
    { key: 'vehicles', icon: 'truck' },
    { key: 'drivers', icon: 'user' },
    { key: 'orders', icon: 'package' },
    { key: 'places', icon: 'buildings' },
];

/** Is the key press "/" outside a text field (the search shortcut)? */
export function isSearchShortcut(event) {
    if (event?.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return false;
    const target = event.target;
    const tag = target?.tagName?.toLowerCase?.();
    return !(tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable);
}

/** Vehicle counts by live state: { all, moving, parked, offline }. */
export function countVehicleStates(vehicles = []) {
    const counts = { all: 0, moving: 0, parked: 0, offline: 0 };
    for (const vehicle of vehicles) {
        counts.all++;
        counts[vehicleMotionState(vehicle)]++;
    }
    return counts;
}

/**
 * The live map's search box and status filter (phase 3 part 4, mockup dash5.png).
 *
 * Top left: one box for order number / plate / vehicle code / driver / place, server-side (live/search, 5 per group,
 * company and permission scoped), debounced 200 ms, "/" focuses it. Results are grouped (รถ / คนขับ / ออเดอร์ /
 * สถานที่) with the match highlighted and a status dot + word; ↑↓ Enter Esc. Picking a vehicle, driver or place
 * flies there and opens its card popup; an order selects its vehicle and draws its stops.
 *
 * Top right: ทั้งหมด / กำลังวิ่ง / จอด / ออฟไลน์ with counts (vehicles on the map) and the ชั้นข้อมูล menu.
 * The live map itself (mapManager.livemap) filters, flies and opens the popups.
 */
export default class MapSearchComponent extends Component {
    @service fetch;
    @service intl;
    @service mapManager;
    @service('order-list-overlay') orderPanel;

    @tracked query = '';
    @tracked results = null;
    @tracked activeIndex = 0;
    @tracked isOpen = false;
    @tracked error = false;
    inputElement = null;
    _onKey = null;

    get liveMap() {
        return this.mapManager.livemap ?? null;
    }

    get filter() {
        return this.liveMap?.vehicleFilter ?? 'all';
    }

    get searchRoute() {
        return this.liveMap?.searchRoute ?? null;
    }

    get filterChips() {
        const counts = countVehicleStates(this.liveMap?.vehicles ?? []);
        return FILTERS.map((key) => ({ key, count: counts[key], isSelected: this.filter === key }));
    }

    /** The chips sit left of the order panel while it is open. */
    get chipsStyle() {
        const right = this.orderPanel?.isOpen ? (Number(this.orderPanel.width) || 400) + 12 : 12;
        return htmlSafe(`right: ${right}px;`);
    }

    get trimmedQuery() {
        return this.query.trim();
    }

    get showDropdown() {
        return this.isOpen && this.trimmedQuery.length > 0;
    }

    get tooShort() {
        return this.trimmedQuery.length < MIN_QUERY_LENGTH;
    }

    /** Dropdown groups, every item numbered for the keyboard. */
    get groups() {
        if (!this.results) return [];
        let index = 0;
        return GROUPS.map(({ key, icon }) => ({
            key,
            items: (this.results[key] ?? []).map((record) => ({ ...this._describe(key, record), kind: key, icon, record, index: index++ })),
        })).filter((group) => group.items.length);
    }

    get items() {
        return this.groups.flatMap((group) => group.items);
    }

    get isSearching() {
        return this.search.isRunning;
    }

    get hasNoResults() {
        return Boolean(this.results) && !this.isSearching && this.items.length === 0;
    }

    _parts(text) {
        return highlightParts(text, this.trimmedQuery);
    }

    /** Title (highlighted), sub-line, status (tone + word) and whether the map can show it, of one result. */
    _describe(kind, r) {
        const noPosition = kind === 'orders' ? !(r.stops?.length || Array.isArray(r.vehicle?.location)) : !Array.isArray(r.location);
        return { ...this._describeKind(kind, r), noPosition };
    }

    _describeKind(kind, r) {
        if (kind === 'vehicles') {
            const state = vehicleMotionState(r);
            return {
                title: this._parts(r.name || r.plate || r.id),
                sub: this._parts([r.plate, r.code, r.driver_name].filter(Boolean).join(' · ')),
                tone: state,
                status: this.intl.t(`${T}.state-${state}`),
            };
        }
        if (kind === 'drivers') {
            return {
                title: this._parts(r.name || r.id),
                sub: this._parts([r.phone, r.code, r.vehicle_name].filter(Boolean).join(' · ')),
                tone: r.online ? 'moving' : 'offline',
                status: this.intl.t(`${T}.driver-${r.online ? 'online' : 'offline'}`),
            };
        }
        if (kind === 'orders') {
            const status = orderStatusDisplay({ status: r.status, driver_assigned_uuid: r.driver_uuid });
            return {
                title: this._parts(r.tracking || r.id),
                sub: this._parts([r.internal, r.vehicle?.plate, r.driver_name].filter(Boolean).join(' · ')),
                tone: `order-${status.tone}`,
                status: status.key ? this.intl.t(`${STATUS_LABEL_PREFIX}.${status.key}`) : status.fallbackLabel,
            };
        }
        const name = r.name || r.id;
        // places imported with only a one-line address carry it as the name too: do not repeat it
        const address = r.address && r.address !== name ? r.address : '';
        return { title: this._parts(name), sub: this._parts(address), tone: null, status: null };
    }

    @task({ restartable: true }) *search(query) {
        this.error = false;
        if (query.length < MIN_QUERY_LENGTH) {
            this.results = null;
            return;
        }
        yield timeout(SEARCH_DEBOUNCE_MS);
        try {
            this.results = yield this.fetch.get('fleet-ops/live/search', { query, limit: 5 });
        } catch {
            this.results = { vehicles: [], drivers: [], orders: [], places: [] };
            this.error = true;
        }
        this.activeIndex = 0;
    }

    @action registerInput(element) {
        this.inputElement = element;
        this._onKey = (event) => {
            // only while the box is shown: the map pane stays mounted, hidden, behind the table and the board
            if (isSearchShortcut(event) && element.offsetParent !== null) {
                event.preventDefault();
                element.focus();
            }
        };
        document.addEventListener('keydown', this._onKey);
    }

    @action unregisterInput() {
        if (this._onKey) document.removeEventListener('keydown', this._onKey);
        this._onKey = null;
        this.inputElement = null;
    }

    @action onInput(event) {
        this.query = event.target.value;
        this.isOpen = true;
        this.activeIndex = 0;
        this.search.perform(this.trimmedQuery);
    }

    @action onFocus() {
        this.isOpen = true;
    }

    /**
     * Close when focus leaves the box and its dropdown. A picked result closes the dropdown first; removing the focused
     * result button then fires focusout during that render, so an already closed dropdown is left alone.
     */
    @action onFocusOut(event) {
        if (!this.isOpen) return;
        if (!event.currentTarget.contains(event.relatedTarget)) this.isOpen = false;
    }

    @action onKeydown(event) {
        const items = this.items;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            this.isOpen = true;
            this.activeIndex = items.length ? (this.activeIndex + 1) % items.length : 0;
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            this.activeIndex = items.length ? (this.activeIndex - 1 + items.length) % items.length : 0;
        } else if (event.key === 'Enter') {
            event.preventDefault();
            const item = items[this.activeIndex];
            if (item) this.select(item);
        } else if (event.key === 'Escape') {
            event.preventDefault();
            if (this.isOpen && this.query) {
                this.isOpen = false;
            } else {
                this.inputElement?.blur();
            }
        }
    }

    @action hover(index) {
        this.activeIndex = index;
    }

    @action select(item) {
        this.isOpen = false;
        this.inputElement?.blur();
        this.liveMap?.focusSearchResult?.(item.kind, item.record);
    }

    @action clear() {
        this.query = '';
        this.results = null;
        this.search.cancelAll();
        this.inputElement?.focus();
    }

    @action clearRoute() {
        this.liveMap?.clearSearchRoute?.();
    }

    @action setFilter(key) {
        this.liveMap?.setVehicleFilter?.(key);
    }

    willDestroy() {
        super.willDestroy(...arguments);
        this.unregisterInput();
    }
}
