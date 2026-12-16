import Controller from '@ember/controller';
import { inject as service } from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { action, get } from '@ember/object';
import { next, run } from '@ember/runloop';
import { debug } from '@ember/debug';
import { buildIdentityStub } from '../../../utils/identity-cell-resource';
import relationValue from '../../../utils/relation-value';

export default class OperationsOrdersIndexController extends Controller {
    @service orderActions;
    @service orderPresentation;
    @service driverActions;
    @service vehicleActions;
    @service store;
    @service orderSocketEvents;
    @service leafletMapManager;
    @service mapDrawer;
    @service orderListOverlay;
    @service geofence;
    @service fetch;
    @service intl;

    /** query params */
    @tracked queryParams = this.orderActions.queryParamsFor([
        'page',
        'limit',
        'sort',
        'query',
        'public_id',
        'internal_id',
        'payload',
        'tracking_number',
        'facilitator',
        'customer',
        'driver',
        'vehicle',
        'pickup',
        'dropoff',
        'created_by',
        'updated_by',
        'created_at',
        'updated_at',
        'scheduled_at',
        'status',
        'type',
        'without_driver',
        'bulk_query',
        'layout',
        'drawerOpen',
        'drawerTab',
        'orderPanelOpen',
        'orderFilter',
        // a link to a boundary on the live map: focus it, edit it or start drawing
        'zone',
        'service_area',
        'editing',
        'creating',
    ]);
    @tracked zone;
    @tracked service_area;
    @tracked editing;
    @tracked creating;
    @tracked page = 1;
    @tracked orderFilter;
    @tracked limit = 50;
    @tracked sort = '-created_at';
    @tracked public_id;
    @tracked internal_id;
    @tracked tracking;
    @tracked facilitator;
    @tracked customer;
    @tracked driver;
    @tracked vehicle;
    @tracked payload;
    @tracked pickup;
    @tracked dropoff;
    @tracked updated_by;
    @tracked created_by;
    @tracked created_at;
    @tracked updated_at;
    @tracked scheduled_at;
    @tracked without_driver;
    @tracked status;
    @tracked type;
    @tracked orderConfig;
    @tracked bulkSearchValue = '';
    @tracked bulk_query = '';
    @tracked layout = 'map';
    /** Layouts already built during this visit; they stay mounted (hidden) until the route is left. */
    @tracked mountedLayouts = { map: false, table: false, kanban: false };
    /** Rows handed to the table while it is pre-rendered in the background (null = all of @model). */
    @tracked prerenderRows = null;
    /** The orders page loaded by the controller when the route deferred it (map layout). */
    @tracked deferredOrders = null;

    /** A deferred page is on its way (the rows on screen are the previous page's). */
    @tracked ordersPending = false;
    #ordersQuery = null;
    #ordersLoad = null;
    #prerender = null;

    /** Runs the boundary request of the URL once, and takes it out of the URL so a reload does not repeat it. */
    openMapRequest() {
        const { zone, service_area, editing, creating } = this;
        if (!zone && !service_area && !creating) return;
        next(() => this.setProperties({ zone: undefined, service_area: undefined, editing: undefined, creating: undefined }));
        this.geofence.openRequest({ zone, service_area, editing, creating });
    }

    /** action buttons */
    get actionButtons() {
        return [
            {
                id: 'refresh',
                icon: 'refresh',
                onClick: this.orderActions.refresh,
                helpText: this.intl.t('common.refresh'),
            },
            {
                // round 2 J.45: split button (last used form + ฟอร์มด่วน / ฟอร์มเต็ม / นำเข้า Excel)
                id: 'create',
                type: 'primary', // the toolbar places the primary action last
                component: 'order/new-order-button',
                permission: 'fleet-ops create order',
            },
            {
                id: 'export',
                text: this.intl.t('common.export'),
                icon: 'long-arrow-up',
                iconClass: 'rotate-icon-45',
                wrapperClass: 'hidden md:flex',
                onClick: this.orderActions.export,
                permission: 'fleet-ops export order',
            },
            {
                id: 'import-orders',
                text: this.intl.t('common.import'),
                icon: 'file-import',
                wrapperClass: 'hidden md:flex',
                onClick: () => this.orderActions.importOrders({ onImportComplete: this.orderActions.refresh }),
                permission: 'fleet-ops import order',
            },
        ];
    }

    /** bulk actions */
    get bulkActions() {
        return [
            {
                id: 'bulk-cancel',
                label: this.intl.t('common.cancel-resource', { resource: this.intl.t('resource.orders') }),
                icon: 'ban',
                fn: this.orderActions.bulkCancel,
                permission: 'fleet-ops cancel order',
            },
            {
                id: 'bulk-delete',
                label: this.intl.t('common.delete-resource', { resource: this.intl.t('resource.orders') }),
                icon: 'trash',
                class: 'text-red-500',
                fn: this.orderActions.bulkDelete,
                permission: 'fleet-ops delete order',
            },
            { separator: true },
            {
                id: 'bulk-dispatch',
                label: this.intl.t('common.dispatch-orders'),
                icon: 'rocket',
                fn: this.orderActions.bulkDispatch,
                permission: 'fleet-ops dispatch order',
            },
            {
                id: 'bulk-assign-driver',
                label: this.intl.t('common.assign-drivers'),
                icon: 'user-plus',
                fn: this.orderActions.bulkAssignDriver,
                permission: 'fleet-ops assign-driver-for order',
            },
        ];
    }

    /** columns */
    get columns() {
        return [
            {
                id: 'public-id',
                sticky: true,
                label: this.intl.t('column.id'),
                valuePath: 'public_id',
                cellComponent: 'table/cell/link-to',
                route: 'operations.orders.index.details',
                onLinkClick: this.orderActions.transition.view,
                permission: 'fleet-ops view order',
                resizable: true,
                sortable: true,
                filterable: true,
                filterComponent: 'filter/string',
            },
            {
                id: 'payload-waypoints-length',
                label: this.intl.t('column.route-type'),
                valuePath: 'payload.waypoints.length',
                cellComponent: 'cell/order-route-type',
                cellKind: false,
                cellClassNames: 'overflow-visible',
                resizable: true,
            },
            {
                id: 'internal-id',
                label: this.intl.t('column.internal-id'),
                valuePath: 'internal_id',
                cellComponent: 'click-to-copy',
                hidden: true,
                resizable: true,
                sortable: true,
                filterable: true,
                // Batch scanning: each scanned or pasted id becomes a chip and all of them match.
                filterComponent: 'filter/multi-input',
                filterComponentPlaceholder: this.intl.t('order.placeholders.filter-internal-id'),
            },
            {
                id: 'payload-public-id',
                label: this.intl.t('column.payload'),
                valuePath: 'payload.public_id',
                cellComponent: 'cell/payload-identity',
                resourcePath: (order) => relationValue(order, 'payload'),
                resizable: true,
                hidden: true,
                filterable: true,
                filterLabel: this.intl.t('column.payload-id'),
                filterParam: 'payload',
                filterComponent: 'filter/string',
            },
            {
                id: 'driver-assigned',
                label: this.intl.t('column.driver-assigned'),
                cellComponent: 'cell/driver-identity',
                valuePath: 'driver_assigned',
                permission: 'fleet-ops view driver',
                action: this.driverActions.panel.view,
                resourcePath: (order) =>
                    relationValue(order, 'driver_assigned') ??
                    buildIdentityStub(order, { type: 'driver', load: () => (order.driver_assigned_uuid ? this.store.findRecord('driver', order.driver_assigned_uuid) : null) }),
                resizable: true,
                sortable: false,
                filterable: true,
                filterComponent: 'filter/model',
                filterComponentPlaceholder: this.intl.t('filter-placeholders.select-order-driver'),
                filterParam: 'driver',
                model: 'driver',
            },
            {
                id: 'pickup-name',
                label: this.intl.t('column.pickup'),
                valuePath: 'pickupName',
                cellComponent: 'cell/place-identity',
                permission: 'fleet-ops view place',
                resourcePath: (order) => relationValue(relationValue(order, 'payload'), 'pickup') ?? buildIdentityStub(order, { type: 'place', nameKey: 'pickupName' }),
                resizable: true,
                sortable: false,
                filterable: true,
                filterComponent: 'filter/model',
                filterOptionLabel: 'address',
                filterComponentPlaceholder: this.intl.t('filter-placeholders.select-order-pickup'),
                filterParam: 'pickup',
                modelNamePath: 'address',
                model: 'place',
            },
            {
                id: 'dropoff-name',
                label: this.intl.t('column.dropoff'),
                valuePath: 'dropoffName',
                cellComponent: 'cell/place-identity',
                permission: 'fleet-ops view place',
                resourcePath: (order) => relationValue(relationValue(order, 'payload'), 'dropoff') ?? buildIdentityStub(order, { type: 'place', nameKey: 'dropoffName' }),
                resizable: true,
                sortable: false,
                filterable: true,
                filterComponent: 'filter/model',
                filterComponentPlaceholder: this.intl.t('filter-placeholders.select-order-dropoff'),
                filterParam: 'dropoff',
                modelNamePath: 'address',
                model: 'place',
            },
            {
                id: 'customer-name',
                label: this.intl.t('column.customer'),
                valuePath: 'customer.name',
                cellComponent: 'cell/customer-identity',
                resourcePath: (order) => relationValue(order, 'customer') ?? buildIdentityStub(order, { type: order.customer_type ?? 'customer', nameKey: 'customer_name' }),
                resizable: true,
                sortable: false,
                hidden: false,
                filterable: true,
                filterComponent: 'filter/model',
                filterComponentPlaceholder: this.intl.t('filter-placeholders.select-order-customer'),
                filterParam: 'customer',
                model: 'customer',
            },
            {
                id: 'vehicle-assigned-display-name',
                label: this.intl.t('column.vehicle-assigned'),
                cellComponent: 'cell/vehicle-identity',
                valuePath: 'vehicle_assigned.display_name',
                permission: 'fleet-ops view vehicle',
                action: this.vehicleActions.panel.view,
                resourcePath: (order) =>
                    relationValue(order, 'vehicle_assigned') ??
                    buildIdentityStub(order, {
                        type: 'vehicle',
                        name: get(order, 'vehicle_assigned.display_name'),
                        load: () => (order.vehicle_assigned_uuid ? this.store.findRecord('vehicle', order.vehicle_assigned_uuid) : null),
                    }),
                hidden: true,
                resizable: true,
                sortable: true,
                filterable: true,
                filterComponent: 'filter/model',
                filterComponentPlaceholder: this.intl.t('filter-placeholders.select-order-vehicle'),
                filterParam: 'vehicle',
                modelNamePath: 'display_name',
                model: 'vehicle',
            },
            {
                id: 'facilitator-name',
                label: this.intl.t('column.facilitator'),
                valuePath: 'facilitator.name',
                cellComponent: 'cell/facilitator-identity',
                resourcePath: (order) => relationValue(order, 'facilitator') ?? buildIdentityStub(order, { type: order.facilitator_type ?? 'facilitator', nameKey: 'facilitator_name' }),
                resizable: true,
                hidden: true,
                sortable: true,
                filterable: true,
                filterComponent: 'filter/model',
                filterComponentPlaceholder: this.intl.t('filter-placeholders.select-order-facilitator'),
                filterParam: 'facilitator',
                model: 'vendor',
            },
            {
                id: 'scheduled-at',
                label: this.intl.t('column.scheduled-at'),
                valuePath: 'scheduledAt',
                sortParam: 'scheduled_at',
                filterParam: 'scheduled_at',
                resizable: true,
                sortable: true,
                filterable: true,
                filterComponent: 'filter/date',
            },
            {
                id: 'item-count',
                label: this.intl.t('column.items'),
                cellComponent: 'table/cell/base',
                valuePath: 'item_count',
                resizable: true,
                hidden: true,
            },
            {
                id: 'transaction-amount',
                label: this.intl.t('column.transaction'),
                cellComponent: 'table/cell/currency',
                valuePath: 'transaction_amount',
                resizable: true,
                hidden: true,
                sortable: true,
            },
            {
                id: 'tracking-number-tracking-number',
                label: this.intl.t('column.tracking'),
                valuePath: 'tracking_number.tracking_number',
                cellComponent: 'click-to-copy',
                resizable: true,
                sortable: false,
                filterable: true,
                filterComponent: 'filter/string',
            },
            {
                id: 'type',
                label: this.intl.t('column.type'),
                valuePath: 'type',
                resizable: true,
                humanize: true,
                sortable: true,
                filterable: true,
                filterComponent: 'filter/model',
                model: 'order-config',
                filterComponentPlaceholder: this.intl.t('filter-placeholders.filter-order-config'),
            },
            {
                id: 'status',
                label: this.intl.t('column.status'),
                valuePath: 'status',
                cellComponent: 'table/cell/status',
                resizable: true,
                sortable: true,
                filterable: true,
                filterComponent: 'filter/multi-option',
                fetchUri: 'orders/statuses',
            },
            {
                id: 'created-at',
                label: this.intl.t('column.created-at'),
                valuePath: 'createdAt',
                sortParam: 'created_at',
                filterParam: 'created_at',
                resizable: true,
                sortable: true,
                filterable: true,
                filterComponent: 'filter/date',
            },
            {
                id: 'updated-at',
                label: this.intl.t('column.updated-at'),
                valuePath: 'updatedAt',
                sortParam: 'updated_at',
                filterParam: 'updated_at',
                resizable: true,
                sortable: true,
                hidden: true,
                filterable: true,
                filterComponent: 'filter/date',
            },
            {
                id: 'created-by-name',
                label: this.intl.t('column.created-by'),
                valuePath: 'created_by_name',
                cellComponent: 'table/cell/user-identity',
                resourcePath: (order) => buildIdentityStub(order, { type: 'user', nameKey: 'created_by_name' }),
                resizable: true,
                hidden: true,
                filterable: true,
                filterComponent: 'filter/model',
                filterComponentPlaceholder: this.intl.t('filter-placeholders.select-user'),
                filterParam: 'created_by',
                model: 'user',
            },
            {
                id: 'updated-by-name',
                label: this.intl.t('column.updated-by'),
                valuePath: 'updated_by_name',
                cellComponent: 'table/cell/user-identity',
                resourcePath: (order) => buildIdentityStub(order, { type: 'user', nameKey: 'updated_by_name' }),
                resizable: true,
                hidden: true,
                filterable: true,
                filterComponent: 'filter/model',
                filterComponentPlaceholder: this.intl.t('filter-placeholders.select-user'),
                filterParam: 'updated_by',
                model: 'user',
            },
            {
                label: '',
                cellComponent: 'table/cell/base',
                filterParam: 'without_driver',
                filterComponent: 'filter/checkbox',
                filterLabel: this.intl.t('column.without-driver-assigned'),
                noFilterLabel: true,
                filterable: true,
                hidden: true,
            },
            {
                id: 'row-actions',
                label: '',
                cellComponent: 'table/cell/dropdown',
                ddButtonText: false,
                ddButtonIcon: 'ellipsis-h',
                ddButtonIconPrefix: 'fas',
                ddMenuLabel: this.intl.t('common.resource-actions', { resource: this.intl.t('resource.order') }),
                cellClassNames: 'overflow-visible',
                wrapperClass: 'flex items-center justify-end mx-2',
                sticky: 'right',
                width: 60,
                actions: this.withPresentationProfile([
                    {
                        id: 'view',
                        label: this.intl.t('common.view-resource', { resource: this.intl.t('resource.order') }),
                        icon: 'eye',
                        fn: this.orderActions.transition.view,
                        permission: 'fleet-ops view order',
                    },
                    {
                        id: 'dispatch',
                        label: this.intl.t('common.dispatch-order'),
                        icon: 'paper-plane',
                        fn: this.orderActions.dispatch,
                        permission: 'fleet-ops dispatch order',
                        isVisible: (order) => order.canBeDispatched,
                    },
                    {
                        id: 'assign-driver',
                        label: this.intl.t('common.assign-driver'),
                        icon: 'edit',
                        fn: this.orderActions.assignDriver,
                        permission: 'fleet-ops update order',
                        isVisible: (order) => !order.has_driver_assigned,
                    },
                    {
                        id: 'unassign-driver',
                        label: this.intl.t('common.unassign-driver'),
                        icon: 'edit',
                        fn: this.orderActions.unassignDriver,
                        permission: 'fleet-ops update order',
                        isVisible: (order) => order.has_driver_assigned,
                    },
                    {
                        id: 'cancel',
                        label: this.intl.t('common.cancel-resource', { resource: this.intl.t('resource.order') }),
                        icon: 'ban',
                        fn: this.orderActions.cancel,
                        permission: 'fleet-ops cancel order',
                    },
                    {
                        separator: true,
                    },
                    {
                        id: 'delete',
                        label: this.intl.t('common.delete-resource', { resource: this.intl.t('resource.order') }),
                        icon: 'trash',
                        fn: this.orderActions.delete,
                        permission: 'fleet-ops delete order',
                    },
                ]),
                sortable: false,
                filterable: false,
                resizable: false,
                searchable: false,
            },
        ];
    }

    /**
     * Hides the row actions an order's presentation profile lists in `hidden.actions`, by id,
     * the same way the details panel does.
     */
    withPresentationProfile(actions) {
        return actions.map((item) => {
            if (!item.id) {
                return item;
            }

            const isVisible = item.isVisible;
            const builtInVisible = (order, ...rest) => (typeof isVisible === 'function' ? isVisible(order, ...rest) : isVisible !== false);
            return {
                ...item,
                isVisible: (order, ...rest) => !this.orderPresentation.isHidden(order, 'actions', item.id) && builtInVisible(order, ...rest),
            };
        });
    }

    constructor() {
        super(...arguments);
        this.orderSocketEvents.startCompany();
    }

    /** The orders the table and board show: the route's page, or the one loaded here for the map layout. */
    get orders() {
        return this.#ordersQuery ? this.deferredOrders : this.model;
    }

    /** The table shows its skeleton rows: nothing loaded yet, or the next page is on its way. */
    get isLoadingOrders() {
        return this.ordersPending || !this.orders;
    }

    /** Route model -> controller: a deferred page is loaded now only when the table or board is mounted. */
    useOrders(model) {
        const query = model?.deferredOrderQuery ?? null;
        this.#ordersQuery = query;
        this.#ordersLoad = null;
        this.ordersPending = false;
        if (!query) {
            this.deferredOrders = null;
            return;
        }
        if (this.mountedLayouts.table || this.mountedLayouts.kanban) {
            // Keep the rows on screen until the new page arrives.
            this.loadOrders();
        } else {
            this.deferredOrders = null;
        }
    }

    /** Load the deferred orders page once per query; resolves with the orders shown. */
    loadOrders() {
        const query = this.#ordersQuery;
        if (!query) return Promise.resolve(this.orders);
        if (this.#ordersLoad) return this.#ordersLoad;
        this.ordersPending = true;
        this.#ordersLoad = this.store.query('order', query).then(
            (orders) => {
                if (this.#ordersQuery === query && !this.isDestroying && !this.isDestroyed) {
                    this.deferredOrders = orders;
                    this.ordersPending = false;
                }
                return orders;
            },
            (error) => {
                if (this.#ordersQuery === query) {
                    this.#ordersLoad = null;
                    if (!this.isDestroying && !this.isDestroyed) this.ordersPending = false;
                }
                debug(`Failed to load orders: ${error?.message ?? error}`);
                return null;
            }
        );
        return this.#ordersLoad;
    }

    /** The open order pane draws its route once the map is shown (opened from the table it has not yet). */
    onMapShown = null;

    @action changeLayout(mode) {
        const previous = this.layout;
        this.layout = mode;
        if (mode === 'table' || mode === 'kanban') this.loadOrders();

        // Keep both the layout being left and the one being shown mounted for the rest of the visit.
        const mounted = { ...this.mountedLayouts };
        let changed = false;
        for (const name of [previous, mode]) {
            if (name in mounted && !mounted[name]) {
                mounted[name] = true;
                changed = true;
            }
        }
        if (changed) this.mountedLayouts = mounted;

        // Pre-render: not started yet -> skip it; under way and the table is wanted now -> render the rest.
        if (this.#prerender && (mode === 'table' || !this.#prerender.started)) {
            this.#stopPrerender();
        }

        if (mode === 'table') {
            this.isSearchVisible = false;
        }

        if (mode === 'map' && this.onMapShown) {
            const show = this.onMapShown;
            this.onMapShown = null;
            show();
        }
    }

    /**
     * Leaving the orders route. `(mut this.table)` keeps the table component on this singleton
     * controller: left set, the next visit's table captures it through its setupTable reference and
     * every visit chains to the previous one (rows, cells and DOM never freed). Layouts are rebuilt
     * on demand next time.
     */
    resetKeepAlive() {
        this.#stopPrerender();
        this.#ordersQuery = null;
        this.#ordersLoad = null;
        this.ordersPending = false;
        this.deferredOrders = null;
        this.table = null;
        this.mountedLayouts = { map: false, table: false, kanban: false };
    }

    /** The live map has loaded its data: build the table in the background once things settle. */
    @action onLiveMapLoaded() {
        this.#schedulePrerender();
    }

    /**
     * Pre-render the (hidden) table so the first switch to it is instant. Starts only after the live
     * map and the order panel have loaded and no long task has run for a while, and then adds a few
     * rows per idle callback, sized to the time left in that idle period, yielding to pending input.
     * Skipped when the table has been shown already or the user switches layout before it starts.
     */
    #schedulePrerender() {
        if (this.#prerender || this.mountedLayouts.table || this.layout !== 'map') return;
        if (typeof window === 'undefined' || typeof window.requestIdleCallback !== 'function') return;
        // Off switch (support / measurements): localStorage['fleetops:prerender'] = 'off'.
        try {
            if (window.localStorage?.getItem('fleetops:prerender') === 'off') return;
        } catch {
            // storage blocked: keep the default
        }

        const job = { started: false, timer: null, idle: null, observer: null, lastLongTask: performance.now(), since: performance.now() };
        this.#prerender = job;
        try {
            job.observer = new PerformanceObserver((list) => {
                for (const entry of list.getEntries()) job.lastLongTask = Math.max(job.lastLongTask, entry.startTime + entry.duration);
            });
            job.observer.observe({ type: 'longtask' });
        } catch {
            job.observer = null;
        }

        const SETTLE_MS = 1500;
        const GIVE_UP_MS = 30000;
        const waitForSettle = () => {
            if (this.#prerender !== job) return;
            const now = performance.now();
            if (now - job.since > GIVE_UP_MS) return this.#stopPrerender();
            const settled = this.orderListOverlay.loaded && now - job.lastLongTask >= SETTLE_MS && now - job.since >= SETTLE_MS;
            if (!settled) {
                job.timer = setTimeout(waitForSettle, 500);
                return;
            }
            // The orders page is loaded only now (deferred on the map layout), then rendered in idle slices.
            this.loadOrders().then(() => {
                if (this.#prerender === job) job.idle = window.requestIdleCallback(renderSlice);
            });
        };

        let rendered = 0;
        let msPerRow = 20;
        const renderSlice = (deadline) => {
            if (this.#prerender !== job || this.isDestroying || this.isDestroyed) return;
            if (navigator.scheduling?.isInputPending?.()) {
                job.idle = window.requestIdleCallback(renderSlice);
                return;
            }
            const rows = typeof this.orders?.toArray === 'function' ? this.orders.toArray() : Array.from(this.orders ?? []);
            if (rows.length === 0) return this.#stopPrerender();

            // First slice: the table shell and one row. Then as many rows as fit the idle time left.
            const fit = Math.max(1, Math.floor((deadline.timeRemaining() - 4) / msPerRow));
            const target = rendered === 0 ? 1 : Math.min(rows.length, rendered + fit);
            const slice = rows.slice(0, target);
            slice.meta = this.orders?.meta;

            const t0 = performance.now();
            run(() => {
                job.started = true;
                if (!this.mountedLayouts.table) this.mountedLayouts = { ...this.mountedLayouts, table: true };
                this.prerenderRows = slice;
            });
            if (rendered > 0) msPerRow = Math.max(2, (performance.now() - t0) / (target - rendered));
            rendered = target;

            if (rendered >= rows.length) {
                // Every row is in: hand the table the model itself (same records, nothing re-renders).
                this.#prerender = null;
                job.observer?.disconnect();
                run(() => (this.prerenderRows = null));
                return;
            }
            job.idle = window.requestIdleCallback(renderSlice);
        };

        job.timer = setTimeout(waitForSettle, 500);
    }

    #stopPrerender() {
        const job = this.#prerender;
        if (!job) return;
        this.#prerender = null;
        clearTimeout(job.timer);
        if (job.idle) window.cancelIdleCallback?.(job.idle);
        job.observer?.disconnect();
        if (this.prerenderRows) this.prerenderRows = null;
    }

    @action importOrders() {
        return this.orderActions.importOrders({ onImportComplete: this.orderActions.refresh });
    }
}
