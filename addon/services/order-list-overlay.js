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

/** The panel's order lists and the live/orders filter of each. */
const ORDER_GROUPS = {
    activeOrders: { active: 1 },
    unassignedOrders: { unassigned: 1 },
};

export default class OrderListOverlayService extends Service {
    @service store;
    @service fetch;
    @service appCache;
    @tracked overlay = null;
    @tracked isOpen = false;
    @tracked width = 400;
    @tracked fleets = [];
    @tracked selectedOrders = [];
    @tracked activeOrders = [];
    @tracked unassignedOrders = [];
    @tracked searchQuery = '';
    @tracked loaded = false;
    /** Server totals of the order lists (the same query as their pages) and pages loaded so far. */
    @tracked totals = { activeOrders: 0, unassignedOrders: 0 };
    @tracked pages = { activeOrders: 0, unassignedOrders: 0 };

    constructor() {
        super(...arguments);
        // Initialize from cache only once (avoids service access during field init)
        this.isOpen = this.appCache.get('fleetops:component:map:order-list:open', false);
    }

    get orderGroups() {
        return {
            activeOrders: this.activeOrders,
            unassignedOrders: this.unassignedOrders,
        };
    }

    get hasSelection() {
        return this.selectedOrders.length > 0;
    }

    /** Every active order, not just the loaded pages: the map toolbar's badge shows the same number. */
    get activeOrdersCount() {
        return this.totals.activeOrders;
    }

    get groupTotals() {
        return this.totals;
    }

    /** Whether an order list has more on the server than it has loaded. */
    get groupHasMore() {
        return {
            activeOrders: this.activeOrders.length < this.totals.activeOrders,
            unassignedOrders: this.unassignedOrders.length < this.totals.unassignedOrders,
        };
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

    #requests() {
        return [this.fetchFleets(), this.fetchCounts(), this.fetchPage(ORDER_GROUPS.activeOrders, 1), this.fetchPage(ORDER_GROUPS.unassignedOrders, 1)];
    }

    #takePrefetched() {
        const prefetched = this.#prefetched;
        this.#prefetched = null;
        return prefetched && Date.now() - prefetched.at < 30000 ? prefetched.requests : null;
    }

    @task *load() {
        try {
            const [fleets, counts, active, unassigned] = yield Promise.all(this.#takePrefetched() ?? this.#requests());

            this.activeOrders = active.orders;
            this.unassignedOrders = unassigned.orders;
            this.totals = {
                activeOrders: active.total ?? counts.active ?? active.orders.length,
                unassignedOrders: unassigned.total ?? counts.unassigned ?? unassigned.orders.length,
            };
            this.pages = { activeOrders: 1, unassignedOrders: 1 };
            this.fleets = this.#withJobCounts(fleets, counts.drivers ?? {});
            this.loaded = true;
        } catch (err) {
            debug(`OrderListOverlayService.load: ${err?.message ?? err}`);
        }
    }

    /** The next page of an order list (activeOrders or unassignedOrders). */
    @task({ drop: true }) *loadMore(group) {
        if (!ORDER_GROUPS[group]) return;

        const page = (this.pages[group] ?? 0) + 1;
        const next = yield this.fetchPage(ORDER_GROUPS[group], page);

        this[group] = uniqueRecords([...this[group], ...next.orders]);
        this.pages = { ...this.pages, [group]: page };
        if (next.total !== null) {
            this.totals = { ...this.totals, [group]: next.total };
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

    @task *searchTask(query) {
        yield timeout(300);
        this.searchQuery = String(query ?? '').trim();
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

            return { orders: uniqueRecords(orders), total: json?.meta?.total ?? null };
        } catch (err) {
            debug(`OrderListOverlayService.fetchPage: ${err?.message ?? err}`);
            return { orders: [], total: null };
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
