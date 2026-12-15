import Service, { inject as service } from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { debug } from '@ember/debug';
import { task, timeout } from 'ember-concurrency';

// Store records are unique instances: keep the first occurrence of each
const uniqueRecords = (records) => [...new Set(records)];

/** Orders per page of the panel's order lists, and the most of a driver's jobs its row lists. */
export const PAGE_SIZE = 30;
export const DRIVER_JOBS_LIMIT = 50;

/**
 * The panel's filter pills, in order: every unfinished order, with a driver, waiting for one, and orders whose
 * driver's location is older than the company's stale threshold. Server-side (live/orders?filter=), remembered
 * in the URL (?orderFilter=, absent for "all").
 */
export const ORDER_FILTERS = ['all', 'assigned', 'unassigned', 'gps_stale'];
export const DEFAULT_STALE_AFTER_SECONDS = 300;
const normalizeFilter = (filter) => (ORDER_FILTERS.includes(filter) ? filter : 'all');
const filterParams = (filter, query = '') => ({ ...(filter === 'all' ? {} : { filter }), ...(query ? { query } : {}) });

export default class OrderListOverlayService extends Service {
    @service store;
    @service fetch;
    @service appCache;
    @service hostRouter;
    @tracked overlay = null;
    @tracked isOpen = false;
    @tracked width = 400;
    @tracked fleets = [];
    @tracked selectedOrders = [];
    /** The selected filter pill's orders, its server total (same query as the pages) and pages loaded. */
    @tracked filter = 'all';
    @tracked orders = [];
    @tracked total = 0;
    @tracked page = 0;
    /** Every pill's count and the map badge's active count, from one aggregate query (live/orders/counts). */
    @tracked filterCounts = { all: 0, assigned: 0, unassigned: 0, gps_stale: 0 };
    @tracked activeOrdersCount = 0;
    @tracked staleAfterSeconds = DEFAULT_STALE_AFTER_SECONDS;
    /** The one expanded card (public id). */
    @tracked expandedOrderId = null;
    @tracked searchQuery = '';
    @tracked loaded = false;

    constructor() {
        super(...arguments);
        // Initialize from cache only once (avoids service access during field init)
        this.isOpen = this.appCache.get('fleetops:component:map:order-list:open', false);
    }

    get hasSelection() {
        return this.selectedOrders.length > 0;
    }

    /** Whether the filtered list has more on the server than it has loaded. */
    get hasMore() {
        return this.orders.length < this.total;
    }

    isSelected(order) {
        const id = order?.public_id ?? order?.id;
        return this.selectedOrders.some((o) => (o.public_id ?? o.id) === id);
    }

    @action handleLoad(overlay) {
        this.setOverlay(overlay);
        this.load.perform();
    }

    @action open() {
        this.setOpen(true);
    }

    @action close() {
        this.setOpen(false);
    }

    @action toggle() {
        this.setOpen(!this.isOpen);
    }

    @action toggleSelectOrder(order) {
        if (!order) return;

        const id = order.public_id ?? order.id;
        const index = this.selectedOrders.findIndex((o) => (o.public_id ?? o.id) === id);

        if (index === -1) {
            this.selectedOrders = [...this.selectedOrders, order];
        } else {
            this.selectedOrders = [...this.selectedOrders.slice(0, index), ...this.selectedOrders.slice(index + 1)];
        }
    }

    @action clearSelection() {
        if (this.selectedOrders.length === 0) return;
        this.selectedOrders = [];
    }

    /** One card expanded at a time: expanding another collapses the first, expanding it again collapses it. */
    @action toggleExpanded(order) {
        const id = order?.public_id ?? order?.id ?? null;
        this.expandedOrderId = this.expandedOrderId === id ? null : id;
    }

    /** A filter pill: reload the list from the server and remember the filter in the URL. */
    @action setFilter(filter) {
        const next = normalizeFilter(filter);
        if (next === this.filter && this.loaded) return;
        this.filter = next;
        // the panel's count belongs to the pressed pill at once; the list's own total replaces it when it arrives
        this.total = this.filterCounts[next] ?? 0;
        this.#writeUrlFilter(next);
        return this.reloadList.perform();
    }

    /** The filter of the current URL (?orderFilter=), "all" without one. */
    readUrlFilter() {
        let route = this.hostRouter?.currentRoute;
        while (route) {
            if (route.queryParams?.orderFilter) return normalizeFilter(route.queryParams.orderFilter);
            route = route.parent;
        }
        return 'all';
    }

    #writeUrlFilter(filter) {
        try {
            this.hostRouter?.transitionTo?.({ queryParams: { orderFilter: filter === 'all' ? null : filter } });
        } catch (err) {
            debug(`OrderListOverlayService.setFilter: ${err?.message ?? err}`);
        }
    }

    @action setSearch(query) {
        this.searchTask.perform(query ?? '');
    }

    /**
     * The panel: the first page of each order list with its total, the fleets with each driver's job
     * count (a driver's jobs load when its row is opened), all requested at once.
     */
    #prefetched = null;

    /**
     * Start the panel's requests before the live map page renders (orders route); load() picks them
     * up. Unused requests are dropped after 30 s.
     */
    prefetch() {
        if (this.#prefetched && Date.now() - this.#prefetched.at < 30000) return;
        this.#prefetched = { at: Date.now(), requests: this.#requests() };
    }

    #requests(filter = this.readUrlFilter()) {
        return { filter, requests: [this.fetchFleets(), this.fetchCounts(), this.fetchPage(filterParams(filter), 1)] };
    }

    #takePrefetched() {
        const prefetched = this.#prefetched;
        this.#prefetched = null;
        return prefetched && Date.now() - prefetched.at < 30000 ? prefetched.requests : null;
    }

    @task *load() {
        try {
            const prefetched = this.#takePrefetched();
            const { filter, requests } = prefetched && prefetched.filter === this.readUrlFilter() ? prefetched : this.#requests();
            const [fleets, counts, first] = yield Promise.all(requests);

            this.filter = filter;
            this.#applyCounts(counts);
            this.#applyPage(first, 1, true);
            this.fleets = this.#withJobCounts(fleets, counts.drivers ?? {});
            this.loaded = true;
        } catch (err) {
            debug(`OrderListOverlayService.load: ${err?.message ?? err}`);
        }
    }

    /** The first page of the selected filter again, with fresh counts (a pill was pressed, or orders were deleted). */
    @task({ restartable: true }) *reloadList() {
        const [counts, first, searched] = yield Promise.all([
            this.fetchCounts(),
            this.fetchPage(filterParams(this.filter, this.searchQuery), 1),
            this.searchQuery ? this.#searchCounts() : null,
        ]);
        this.#applyCounts(counts, searched);
        this.#applyPage(first, 1, true);
        this.expandedOrderId = null;
    }

    /** The next page of the filtered list. */
    @task({ drop: true }) *loadMore() {
        const page = this.page + 1;
        const next = yield this.fetchPage(filterParams(this.filter, this.searchQuery), page);
        this.#applyPage(next, page, false);
    }

    /** Each pill's count for the current search: the list's total per filter (the counts endpoint has no search). */
    async #searchCounts() {
        const pages = await Promise.all(ORDER_FILTERS.map((filter) => this.fetchPage(filterParams(filter, this.searchQuery), 1, 1)));
        return Object.fromEntries(ORDER_FILTERS.map((filter, i) => [filter, pages[i].total ?? 0]));
    }

    #applyCounts(counts = {}, searched = null) {
        const filters = searched ?? counts.filters ?? {};
        this.filterCounts = {
            all: filters.all ?? 0,
            assigned: filters.assigned ?? 0,
            unassigned: filters.unassigned ?? counts.unassigned ?? 0,
            gps_stale: filters.gps_stale ?? 0,
        };
        this.activeOrdersCount = counts.active ?? 0;
    }

    #applyPage(result, page, replace) {
        this.orders = replace ? result.orders : uniqueRecords([...this.orders, ...result.orders]);
        this.page = page;
        if (result.total !== null) {
            this.total = result.total;
        } else if (replace) {
            this.total = this.filterCounts[this.filter] ?? result.orders.length;
        }
        if (result.staleAfterSeconds) {
            this.staleAfterSeconds = result.staleAfterSeconds;
        }
    }

    /** A driver row was opened or closed: list the driver's jobs the first time it opens. */
    @action toggleDriverJobs(driver, isOpen) {
        if (isOpen) {
            this.loadDriverJobs.perform(driver);
        }
    }

    @task *loadDriverJobs(driver) {
        if (!driver || driver._panelJobsLoaded) return;

        const jobs = yield this.fetchPage({ driver: driver.id }, 1, DRIVER_JOBS_LIMIT);
        driver.set('_panelActiveJobs', jobs.orders);
        driver.set('_panelJobCount', jobs.total ?? jobs.orders.length);
        driver.set('_panelJobsLoaded', true);
    }

    /** Search (tracking number, public or internal id, from the start): server-side, 300 ms after typing stops. */
    @task({ restartable: true }) *searchTask(query) {
        yield timeout(300);
        const next = String(query ?? '').trim();
        if (next === this.searchQuery) return;
        this.searchQuery = next;
        yield this.reloadList.perform();
    }

    // Fleets with their drivers and each driver's current job, but no job lists (driver_jobs=count)
    async fetchFleets() {
        try {
            return await this.store.query('fleet', {
                with: ['serviceArea', 'drivers.currentJob'],
                without: ['drivers.fleets'],
                driver_jobs: 'count',
            });
        } catch (err) {
            debug(`OrderListOverlayService.fetchFleets: ${err?.message ?? err}`);
            return [];
        }
    }

    // Totals of the order lists and each driver's unfinished jobs, from the same query as the lists
    async fetchCounts() {
        try {
            return (await this.fetch.get('fleet-ops/live/orders/counts')) ?? {};
        } catch (err) {
            debug(`OrderListOverlayService.fetchCounts: ${err?.message ?? err}`);
            return {};
        }
    }

    // One page of live orders ({ orders, total }); total is null when the request failed
    async fetchPage(params, page, limit = PAGE_SIZE) {
        try {
            const json = await this.fetch.get('fleet-ops/live/orders', { ...params, page, limit });
            const orders = this.fetch.normalizeModel(json?.orders ?? [], 'order');

            return { orders: uniqueRecords(orders), total: json?.meta?.total ?? null, staleAfterSeconds: json?.meta?.stale_after_seconds ?? null };
        } catch (err) {
            debug(`OrderListOverlayService.fetchPage: ${err?.message ?? err}`);
            return { orders: [], total: null, staleAfterSeconds: null };
        }
    }

    // Each driver row shows its job count; its jobs are listed (again) when the row is opened
    #withJobCounts(fleets, counts) {
        return fleets.map((fleet) => {
            fleet.drivers = fleet.drivers.map((driver) => {
                driver.set('_panelActiveJobs', []);
                driver.set('_panelJobCount', counts[driver.id] ?? 0);
                driver.set('_panelJobsLoaded', false);
                return driver;
            });
            return fleet;
        });
    }

    setOverlay(overlay) {
        this.overlay = overlay;
    }

    setOpen(wantsOpen) {
        this.isOpen = !!wantsOpen;
        this.appCache.set('fleetops:component:map:order-list:open', this.isOpen);
    }
}
