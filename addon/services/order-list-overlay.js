import Service, { inject as service } from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { debug } from '@ember/debug';
import { task, timeout } from 'ember-concurrency';

// Store records are unique instances: keep the first occurrence of each
const uniqueRecords = (records) => [...new Set(records)];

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

    get activeOrdersCount() {
        return this.activeOrders.length;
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

    @task *load() {
        try {
            // The three lists are independent requests. Each list is the server's rows plus the
            // matching orders already in the store, so the lists are built once all have loaded
            // (the jobs the fleets bring in count for the order lists too, whatever finishes first).
            const [fleets, unassigned, active] = yield Promise.all([this.fetchFleets(), this.fetchLiveOrders({ unassigned: 1 }), this.fetchLiveOrders({ active: 1 })]);

            this.fleets = this.#withPanelJobs(fleets);
            this.unassignedOrders = uniqueRecords([...unassigned, ...this.#peekUnassignedOrders()]);
            this.activeOrders = uniqueRecords([...active, ...this.#peekActiveOrders()]);
            this.loaded = true;
        } catch (err) {
            debug(`OrderListOverlayService.load: ${err?.message ?? err}`);
        }
    }

    @task *searchTask(query) {
        yield timeout(300);
        this.searchQuery = String(query ?? '').trim();
    }

    // The server sends each driver's unfinished jobs (newest first, capped per driver) as compact rows
    async fetchFleets() {
        try {
            return await this.store.query('fleet', {
                with: ['serviceArea', 'drivers.jobs', 'drivers.currentJob'],
                without: ['drivers.fleets'],
            });
        } catch (err) {
            debug(`OrderListOverlayService.fetchFleets: ${err?.message ?? err}`);
            return [];
        }
    }

    // No list of the order ids already loaded is sent (it grew with every order seen and made
    // each URL, and so the server's live cache key, unique); duplicates are dropped here instead.
    async fetchLiveOrders(params) {
        try {
            return await this.fetch.get('fleet-ops/live/orders', params, {
                normalizeToEmberData: true,
                normalizeModelType: 'order',
                expirationInterval: 5,
                expirationIntervalUnit: 'minute',
            });
        } catch (err) {
            debug(`OrderListOverlayService.fetchLiveOrders: ${err?.message ?? err}`);
            return [];
        }
    }

    // For each driver, the active jobs the panel shows: its own plus those assigned to it in the store
    #withPanelJobs(fleets) {
        return fleets.map((fleet) => {
            fleet.drivers = fleet.drivers.map((driver) => {
                driver.set('_panelActiveJobs', uniqueRecords([...driver.activeJobs, ...this.#peekDriverActiveOrders(driver)]));
                return driver;
            });
            return fleet;
        });
    }

    #peekOrders(filterFn) {
        const records = this.store.peekAll('order');
        const predicate = typeof filterFn === 'function' ? filterFn : () => true;
        return records.filter(predicate);
    }

    #peekUnassignedOrders() {
        return this.#peekOrders((order) => !order.driver_assigned_uuid);
    }

    #peekActiveOrders() {
        // Consider an order "active" if it has an assigned driver and is not terminal
        const TERMINAL = ['created', 'completed', 'canceled', 'expired', 'order_canceled', 'pending'];
        return this.#peekOrders((order) => !!order.driver_assigned && !TERMINAL.includes(order.status));
    }

    #peekDriverActiveOrders(driver) {
        const TERMINAL = ['created', 'completed', 'canceled', 'expired', 'order_canceled', 'pending'];
        return this.#peekOrders((order) => !!order.driver_assigned && order.driver_assigned?.id === driver.id && !TERMINAL.includes(order.status));
    }

    setOverlay(overlay) {
        this.overlay = overlay;
    }

    setOpen(wantsOpen) {
        this.isOpen = !!wantsOpen;
        this.appCache.set('fleetops:component:map:order-list:open', this.isOpen);
    }
}
