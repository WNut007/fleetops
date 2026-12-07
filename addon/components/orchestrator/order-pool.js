import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { isArray } from '@ember/array';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { task, timeout } from 'ember-concurrency';
import DelayedFlag from '@fleetbase/ember-ui/utils/delayed-flag';

/** Quick filter chips (server-side, review fix 7.1). */
// cc-review-1: the advanced filter lists every status, not only the ones in the current pool (an empty pool gave an
// empty list: "No results found").
const ORDER_STATUSES = ['created', 'dispatched', 'started', 'completed', 'canceled'];

const CHIPS = ['all', 'scheduled', 'today', 'urgent', 'unassigned', 'imported'];
const SEARCH_DEBOUNCE_MS = 300;

/**
 * Orchestrator::OrderPool
 *
 * Left panel of the Orchestrator Workbench. Displays the filterable,
 * searchable list of orders available for allocation. Handles order
 * selection (checkbox + click) and drag initiation.
 *
 * @arg orders              - The loaded pages of orders (100 per page) for the current query
 * @arg total               - How many orders match the query on the server
 * @arg query               - { q, filter, country, type, status, date } (owned by the workbench)
 * @arg onQueryChange       - Action(patch) — search / chip / advanced filter changed: reload from the server
 * @arg hasMore, onLoadMore, isLoadingMore - "โหลดเพิ่มอีก 100"
 * @arg isRefreshing        - The list is reloading for a new query (old cards stay, faded)
 * @arg error, onRetry      - The last load failed (inline "โหลดไม่สำเร็จ · ลองใหม่")
 * @arg selectedOrderIds    - TrackedIdSet of selected order public_ids (kept across loads and filters)
 * @arg isLoading           - First load (skeleton cards)
 * @arg cardFields          - Configured card fields { standard: [], byConfig: {}, meta: [] }
 * @arg onToggleSelection   - Action(order) — toggle order selection
 * @arg onClearSelection    - Action — clear all selections
 * @arg onDragStart         - Action(order, event) — drag start handler
 * @arg onOpenImport        - Action — open import modal
 */

/**
 * Default standard fields shown when no card-field settings have been saved.
 */
const DEFAULT_FIELDS = [
    { key: 'pickup', icon: 'location-crosshairs', iconClass: 'text-green-400' },
    { key: 'dropoff', icon: 'location-dot', iconClass: 'text-red-400' },
    { key: 'scheduled_at', icon: 'clock', highlight: 'text-blue-500 dark:text-blue-400' },
    { key: 'customer', icon: 'user' },
    { key: 'driver_assigned', icon: 'id-badge' },
    { key: 'vehicle_assigned', icon: 'truck' },
    { key: 'created_at', icon: 'calendar-plus', highlight: 'text-gray-500 dark:text-gray-400' },
];

/** Icon/highlight metadata for known standard field keys. */
const FIELD_META = {
    tracking: { icon: 'hashtag' },
    status: { icon: 'circle-dot' },
    scheduled_at: { icon: 'clock', highlight: 'text-blue-500 dark:text-blue-400' },
    customer: { icon: 'user' },
    type: { icon: 'tag' },
    notes: { icon: 'note-sticky' },
    priority: { icon: 'flag' },
    dropoff: { icon: 'location-dot', iconClass: 'text-red-400' },
    pickup: { icon: 'location-crosshairs', iconClass: 'text-green-400' },
    driver_assigned: { icon: 'id-badge' },
    vehicle_assigned: { icon: 'truck' },
    created_at: { icon: 'calendar-plus', highlight: 'text-gray-500 dark:text-gray-400' },
};

export default class OrchestratorOrderPoolComponent extends Component {
    @service intl;
    @service store;

    /** Order types (order configs) of the company, loaded once for the advanced filter. */
    @tracked orderConfigs = [];

    @task *loadOrderConfigs() {
        try {
            const configs = yield this.store.findAll('order-config');
            this.orderConfigs = configs.toArray();
        } catch {
            this.orderConfigs = [];
        }
    }

    // ── Search / quick filter chip (mirrors @query; the server does the filtering) ──
    @tracked orderSearch = this.args.query?.q ?? '';
    /** The chip or control whose request is running: it shows the spinner (only once the wait passes 300 ms). */
    @tracked pending = null;
    busy = new DelayedFlag();

    get orderFilter() {
        return this.args.query?.filter ?? 'all';
    }

    get chips() {
        return CHIPS.map((key) => ({ key, label: this.intl.t(`orchestrator.filter-${key}`), active: this.orderFilter === key }));
    }

    // ── Card body collapse state (hides entire card body) ─────────────────
    @tracked collapsedOrderIds = new Set();
    // ── Inline route collapse state (hides route stop list inside card) ───
    @tracked collapsedRouteIds = new Set();

    // ── Advanced filter panel ─────────────────────────────────────────────────
    @tracked showAdvanced = false;
    get advancedCountry() {
        return this.args.query?.country ?? null;
    }
    get advancedType() {
        return this.args.query?.type ?? null;
    }
    get advancedStatus() {
        return this.args.query?.status ?? null;
    }
    get advancedDate() {
        return this.args.query?.date ?? null;
    }

    // ── Quick filter ──────────────────────────────────────────────────────────

    @action onSearchInput(event) {
        this.orderSearch = event.target.value;
        this.searchTask.perform(this.orderSearch);
    }

    /** Debounced 300 ms after typing stops; typing again restarts it (the workbench cancels the older request). */
    @task({ restartable: true }) *searchTask(value) {
        yield timeout(value ? SEARCH_DEBOUNCE_MS : 0);
        this._change('search', { q: value.trim() });
    }

    @action clearSearch() {
        this.orderSearch = '';
        this.searchTask.cancelAll();
        this._change('search', { q: '' });
    }

    @action setFilter(filter) {
        if (filter === this.orderFilter) return;
        this._change(`chip:${filter}`, { filter });
    }

    _change(source, patch) {
        this.pending = source;
        this.args.onQueryChange?.(patch);
    }

    /** Follows @isRefreshing / @isLoadingMore so spinners appear only for slow requests and never flash. */
    @action syncBusy() {
        const busy = Boolean(this.args.isRefreshing || this.args.isLoadingMore || this.searchTask.isRunning);
        this.busy.set(busy);
        if (!busy) this.pending = null;
    }

    get isSearching() {
        return this.searchTask.isRunning || (this.busy.visible && this.pending === 'search');
    }

    @action isPending(source) {
        return this.busy.visible && this.pending === source;
    }

    get hasQuery() {
        const q = this.args.query ?? {};
        return Boolean(q.q || (q.filter && q.filter !== 'all') || q.country || q.type || q.status || q.date);
    }

    /** "100 จาก 500"; with search text "พบ 12 รายการ"; while a slow request runs "กำลังค้นหา…". */
    get countText() {
        if (this.busy.visible && (this.args.isRefreshing || this.searchTask.isRunning)) return this.intl.t('orchestrator.searching');
        const loaded = this.args.orders?.length ?? 0;
        const total = this.args.total ?? loaded;
        if (this.args.query?.q) return this.intl.t('orchestrator.found-count', { count: total });
        return this.intl.t('orchestrator.loaded-of-total', { loaded, total });
    }

    get remainingToLoad() {
        const loaded = this.args.orders?.length ?? 0;
        return Math.max(0, Math.min(100, (this.args.total ?? loaded) - loaded));
    }

    @action isSelected(id) {
        return this.args.selectedOrderIds?.has?.(id) ?? false;
    }

    get selectedCount() {
        return this.args.selectedOrderIds?.size ?? 0;
    }

    willDestroy() {
        super.willDestroy(...arguments);
        this.busy.destroy();
    }

    @action stopPropagation(event) {
        event?.stopPropagation();
    }

    // ── Waypoint collapse actions ─────────────────────────────────────────

    @action toggleWaypointCollapse(orderId, event) {
        event?.stopPropagation();
        const next = new Set(this.collapsedOrderIds);
        if (next.has(orderId)) {
            next.delete(orderId);
        } else {
            next.add(orderId);
        }
        this.collapsedOrderIds = next;
    }

    get allWaypointsCollapsed() {
        const orders = this.filteredOrders ?? [];
        return orders.length > 0 && orders.every((o) => this.collapsedOrderIds.has(o.public_id));
    }

    @action toggleAllWaypoints() {
        if (this.allWaypointsCollapsed) {
            this.collapsedOrderIds = new Set();
        } else {
            const ids = (this.filteredOrders ?? []).map((o) => o.public_id).filter(Boolean);
            this.collapsedOrderIds = new Set(ids);
        }
    }

    @action collapseAllWaypoints() {
        const ids = (this.filteredOrders ?? []).map((o) => o.public_id).filter(Boolean);
        this.collapsedOrderIds = new Set(ids);
    }

    @action expandAllWaypoints() {
        this.collapsedOrderIds = new Set();
    }

    @action isWaypointCollapsed(orderId) {
        return this.collapsedOrderIds.has(orderId);
    }

    // ── Inline route collapse actions ────────────────────────────────────

    @action toggleRouteCollapse(orderId, event) {
        event?.stopPropagation();
        const next = new Set(this.collapsedRouteIds);
        if (next.has(orderId)) {
            next.delete(orderId);
        } else {
            next.add(orderId);
        }
        this.collapsedRouteIds = next;
    }

    @action isRouteCollapsed(orderId) {
        return this.collapsedRouteIds.has(orderId);
    }

    /**
     * orderRouteStops — returns an array of { label, address } objects
     * representing the ordered route stops for an order, using A/B/C labels.
     */
    @action orderRouteStops(order) {
        const stops = [];
        const payload = order.payload;

        if (!payload) {
            if (order.pickup_name) stops.push(order.pickup_name);
            if (order.dropoff_name) stops.push(order.dropoff_name);
            return stops.map((address, i) => ({ label: String.fromCharCode(65 + i), address }));
        }

        if (payload.pickup) {
            stops.push(payload.pickup.address ?? payload.pickup.street1 ?? payload.pickup.name ?? '—');
        }

        const waypoints = typeof payload.waypoints?.toArray === 'function' ? payload.waypoints.toArray() : isArray(payload.waypoints) ? payload.waypoints : [];

        for (const wp of waypoints) {
            const place = wp.place ?? wp;
            stops.push(place.address ?? place.street1 ?? place.name ?? '—');
        }

        if (payload.dropoff) {
            stops.push(payload.dropoff.address ?? payload.dropoff.street1 ?? payload.dropoff.name ?? '—');
        }

        if (stops.length === 0) {
            if (order.pickup_name) stops.push(order.pickup_name);
            if (order.dropoff_name) stops.push(order.dropoff_name);
        }

        return stops.map((address, i) => ({ label: String.fromCharCode(65 + i), address }));
    }

    // ── Advanced filter panel ─────────────────────────────────────────────────

    @action toggleAdvanced() {
        this.showAdvanced = !this.showAdvanced;
        if (this.showAdvanced && !this.orderConfigs.length && !this.loadOrderConfigs.isRunning) this.loadOrderConfigs.perform();
    }

    @action setAdvancedCountry(value) {
        this._change('advanced', { country: value || null });
    }

    @action setAdvancedType(event) {
        this._change('advanced', { type: event.target.value || null });
    }

    @action setAdvancedStatus(event) {
        this._change('advanced', { status: event.target.value || null });
    }

    @action setAdvancedDate(event) {
        this._change('advanced', { date: event.target.value || null });
    }

    @action selectAdvancedType(option) {
        this._change('advanced', { type: option?.value || null });
    }

    @action selectAdvancedStatus(option) {
        this._change('advanced', { status: option?.value || null });
    }

    /** DatePicker reports yyyy-MM-dd (or '' when cleared), the format the filter always used. */
    @action selectAdvancedDate(formatted) {
        this._change('advanced', { date: (Array.isArray(formatted) ? formatted[0] : formatted) || null });
    }

    /** Status choices with their Thai / English names (order-status.*), raw value as the fallback label. */
    get statusOptions() {
        return this.availableStatuses.map((value) => {
            const key = `order-status.${value}`;
            return { value, label: this.intl.exists(key) ? this.intl.t(key) : value };
        });
    }

    get selectedStatusOption() {
        return this.statusOptions.find((option) => option.value === this.advancedStatus) ?? null;
    }

    @action clearAdvancedFilters() {
        this._change('advanced', { country: null, type: null, status: null, date: null });
    }

    get hasAdvancedFilters() {
        return !!(this.advancedCountry || this.advancedType || this.advancedStatus || this.advancedDate);
    }

    /** Unique order types derived from the current order pool. */
    get availableTypes() {
        const orders = this.args.orders ?? [];
        const names = new Map(this.orderConfigs.map((c) => [c.key, c.name]));
        const keys = [...new Set([...this.orderConfigs.map((c) => c.key), ...orders.map((o) => o.type), this.advancedType].filter(Boolean))];
        return keys.map((value) => ({ value, label: names.get(value) || value })).sort((a, b) => String(a.label).localeCompare(String(b.label), 'th'));
    }

    get selectedTypeOption() {
        return this.availableTypes.find((option) => option.value === this.advancedType) ?? null;
    }

    /** Unique order statuses derived from the current order pool. */
    get availableStatuses() {
        const orders = this.args.orders ?? [];
        const statuses = [...new Set([...ORDER_STATUSES, ...orders.map((o) => o.status), this.advancedStatus].filter(Boolean))];
        return statuses;
    }

    // ── Filtered orders ───────────────────────────────────────────────────────

    /** The server already applied search, chips and advanced filters (review fix 7.1). */
    get filteredOrders() {
        return this.args.orders ?? [];
    }

    get selectedOrderIdsArray() {
        return this.args.selectedOrderIds?.toArray?.() ?? [...(this.args.selectedOrderIds ?? [])];
    }

    // ── Card field resolution ─────────────────────────────────────────────────

    /**
     * resolvedCardFields — @action so Glimmer allows it to be invoked with
     * arguments from HBS:  {{#each (this.resolvedCardFields order) as |field|}}
     */
    @action resolvedCardFields(order) {
        const cardFields = this.args.cardFields;

        if (!cardFields) {
            return DEFAULT_FIELDS.map(({ key, icon, iconClass, highlight }) => {
                const { value, label } = this._resolveStandardFieldFull(order, key);
                if (!value) return null;
                return { label, value, icon, iconClass, highlight };
            }).filter(Boolean);
        }

        const fields = [];

        for (const key of cardFields.standard ?? []) {
            const { value, label } = this._resolveStandardFieldFull(order, key);
            if (!value) continue;
            const meta = FIELD_META[key] ?? {};
            fields.push({ label, value, ...meta });
        }

        const configUuid = order.order_config_uuid;
        if (configUuid && cardFields.byConfig?.[configUuid]) {
            for (const fieldKey of cardFields.byConfig[configUuid]) {
                let label = fieldKey;
                let value = null;

                const cfvCollection = order.custom_field_values ?? order.customFieldValues ?? [];
                const cfvArray = typeof cfvCollection?.toArray === 'function' ? cfvCollection.toArray() : isArray(cfvCollection) ? cfvCollection : [];

                for (const cfv of cfvArray) {
                    const cf = cfv.custom_field ?? (typeof cfv.customField?.get === 'function' ? cfv.customField : null) ?? cfv.customField ?? null;

                    const cfName = cf?.name ?? cf?.get?.('name') ?? '';
                    const cfLabel = cf?.label ?? cf?.get?.('label') ?? '';

                    if (cfName !== fieldKey && cfLabel !== fieldKey) continue;

                    const rawVal = cfv.value ?? null;
                    if (rawVal !== null && rawVal !== undefined) {
                        label = cfLabel || cfName || fieldKey;
                        value = typeof rawVal === 'object' ? JSON.stringify(rawVal) : String(rawVal);
                    }
                    break;
                }

                if (value !== null && value !== '') {
                    fields.push({ label, value });
                }
            }
        }

        for (const key of cardFields.meta ?? []) {
            const val = order.meta?.[key];
            if (val !== undefined && val !== null) {
                fields.push({ label: key, value: String(val) });
            }
        }

        return fields;
    }

    @action priorityBadgeStatus(priority) {
        if (priority >= 75) return 'error';
        if (priority >= 50) return 'warning';
        return 'info';
    }

    _resolveStandardFieldFull(order, key) {
        const t = (k) => {
            try {
                return this.intl.t(`orchestrator.${k}`);
            } catch {
                return k;
            }
        };
        const map = {
            tracking: { label: t('field-tracking'), value: order.tracking ?? order.public_id },
            status: { label: t('field-status'), value: order.status },
            scheduled_at: { label: t('scheduled'), value: order.scheduled_at ? this._formatDate(order.scheduled_at) : null },
            customer: { label: t('customer'), value: order.customer?.name },
            type: { label: t('field-type'), value: order.type },
            notes: { label: t('field-notes'), value: order.notes },
            priority: { label: t('field-priority'), value: order.orchestrator_priority != null ? String(order.orchestrator_priority) : null },
            dropoff: { label: t('dropoff'), value: order.payload?.dropoff?.address ?? order.dropoff_name },
            pickup: { label: t('pickup'), value: order.payload?.pickup?.address ?? order.pickup_name },
            driver_assigned: { label: t('driver-assigned'), value: order.driver_assigned?.name },
            vehicle_assigned: { label: t('vehicle-assigned'), value: order.vehicle_assigned?.display_name ?? order.vehicle_assigned?.name },
            created_at: { label: t('created'), value: order.created_at ? this._formatDate(order.created_at) : null },
        };
        return map[key] ?? { label: key, value: order[key] != null ? String(order[key]) : null };
    }

    _formatDate(date) {
        if (!date) return null;
        try {
            const d = new Date(date);
            const locale = String(this.intl.primaryLocale ?? '').toLowerCase();
            const thai = locale.startsWith('th');
            const day = new Intl.DateTimeFormat(thai ? 'th-TH-u-ca-gregory-nu-latn' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(d);
            const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
            return `${day} ${time}`;
        } catch {
            return String(date);
        }
    }
}
