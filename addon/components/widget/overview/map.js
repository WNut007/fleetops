import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { task, timeout } from 'ember-concurrency';
import WidgetLiveFleetComponent from '../live-fleet';
import overviewStore from '../../../utils/dashboard-overview-store';

/** km/h above which an online vehicle counts as moving. */
export const MOVING_SPEED = 3;
const ORDER_SEARCH_MIN_CHARS = 3;
const MAX_LOCAL_RESULTS = 5;

export function vehicleState(vehicle) {
    if (!vehicle?.online) return 'offline';
    return (vehicle.speed ?? 0) > MOVING_SPEED ? 'moving' : 'parked';
}

const normalize = (value) => String(value ?? '').toLowerCase();

/** Does any of the fields contain every word of the query (any order)? */
export function matches(query, ...fields) {
    const words = normalize(query).split(/\s+/).filter(Boolean);
    if (!words.length) return false;
    const haystack = fields.map(normalize).join(' ');
    return words.every((word) => haystack.includes(word));
}

/**
 * The overview dashboard's big map: the live-fleet map plus a search box (vehicle, plate, driver,
 * order number), status chips (all / moving / parked / offline) and a layers menu. Shares the
 * live-fleet template; `isOverview` switches its chrome.
 */
export default class WidgetOverviewMapComponent extends WidgetLiveFleetComponent {
    static widgetId = 'fleet-ops-overview-map-widget';

    @service store;
    @service router;

    @tracked filter = 'all';
    @tracked query = '';
    @tracked orderResults = [];
    @tracked activeIndex = 0;
    @tracked showVehicles = true;
    @tracked showDrivers = true;

    get isOverview() {
        return true;
    }

    /** The selected fleet's members (uuids), or null when every fleet is shown. */
    get fleetMembers() {
        const fleet = overviewStore.data?.fleet;
        return fleet ? { drivers: new Set(fleet.drivers ?? []), vehicles: new Set(fleet.vehicles ?? []) } : null;
    }

    /** Vehicles of the selected fleet (all when none is selected): chips, markers and search use these. */
    get fleetVehicles() {
        const members = this.fleetMembers;
        return members ? this.vehicles.filter((v) => members.vehicles.has(v.uuid)) : this.vehicles;
    }

    get fleetDrivers() {
        const members = this.fleetMembers;
        return members ? this.drivers.filter((d) => members.drivers.has(d.uuid)) : this.drivers;
    }

    get vehicleStates() {
        const counts = { all: this.fleetVehicles.length, moving: 0, parked: 0, offline: 0 };
        for (const vehicle of this.fleetVehicles) counts[vehicleState(vehicle)]++;
        return counts;
    }

    get filterChips() {
        const counts = this.vehicleStates;
        return ['all', 'moving', 'parked', 'offline'].map((key) => ({ key, count: counts[key] }));
    }

    get visibleVehicles() {
        if (!this.showVehicles) return [];
        if (this.filter === 'all') return this.fleetVehicles;
        return this.fleetVehicles.filter((vehicle) => vehicleState(vehicle) === this.filter);
    }

    /** Drivers are shown with "all" only: the chips describe vehicles. */
    get visibleDrivers() {
        return this.showDrivers && this.filter === 'all' ? this.fleetDrivers : [];
    }

    get showResults() {
        return this.query.trim().length > 0;
    }

    get vehicleResults() {
        return this.fleetVehicles
            .filter((v) => matches(this.query, v.name, v.plate_number, v.public_id, v.driver_name))
            .slice(0, MAX_LOCAL_RESULTS)
            .map((v) => {
                const state = vehicleState(v);
                return {
                    kind: 'vehicle',
                    icon: 'truck',
                    title: v.name || v.plate_number || v.public_id,
                    subtitle: [v.plate_number, v.driver_name].filter(Boolean).join(' · '),
                    statusKey: `widget.overview.map.filter-${state}`,
                    tone: state,
                    lat: v.lat,
                    lng: v.lng,
                };
            });
    }

    get driverResults() {
        return this.fleetDrivers
            .filter((d) => matches(this.query, d.name, d.public_id))
            .slice(0, MAX_LOCAL_RESULTS)
            .map((d) => ({
                kind: 'driver',
                icon: 'id-card',
                title: d.name || d.public_id,
                subtitle: d.public_id,
                statusKey: d.online ? 'widget.overview.map.online' : 'widget.overview.map.filter-offline',
                tone: d.online ? 'moving' : 'offline',
                lat: d.lat,
                lng: d.lng,
            }));
    }

    /** Results grouped for the dropdown, each item numbered for keyboard selection. */
    get resultGroups() {
        let index = 0;
        return [
            { key: 'vehicles', items: this.vehicleResults },
            { key: 'drivers', items: this.driverResults },
            { key: 'orders', items: this.orderResults },
        ]
            .filter((group) => group.items.length)
            .map((group) => ({ ...group, items: group.items.map((item) => ({ ...item, index: index++ })) }));
    }

    get flatResults() {
        return this.resultGroups.flatMap((group) => group.items);
    }

    @task({ restartable: true }) *searchOrders(query) {
        this.orderResults = [];
        if (query.trim().length < ORDER_SEARCH_MIN_CHARS) return;
        yield timeout(250);
        try {
            const orders = yield this.store.query('order', { query: query.trim(), limit: MAX_LOCAL_RESULTS });
            const toResult = (order) => ({
                kind: 'order',
                icon: 'box-open',
                title: order.tracking || order.public_id,
                subtitle: [order.public_id, order.driver_name].filter(Boolean).join(' · '),
                statusKey: null,
                id: order.public_id,
            });
            this.orderResults = Array.from(orders).slice(0, MAX_LOCAL_RESULTS).map(toResult);
        } catch {
            this.orderResults = [];
        }
    }

    @action setFilter(key) {
        this.filter = key;
    }

    @action toggleLayer(name) {
        this[name] = !this[name];
    }

    @action onSearchInput(event) {
        this.query = event.target.value;
        this.activeIndex = 0;
        this.searchOrders.perform(this.query);
    }

    @action onSearchKeydown(event) {
        const results = this.flatResults;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            this.activeIndex = Math.min(this.activeIndex + 1, Math.max(results.length - 1, 0));
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            this.activeIndex = Math.max(this.activeIndex - 1, 0);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            const item = results[this.activeIndex];
            if (item) this.selectResult(item);
        } else if (event.key === 'Escape') {
            this.clearSearch();
            event.target?.blur?.();
        }
    }

    @action clearSearch() {
        this.query = '';
        this.orderResults = [];
        this.searchOrders.cancelAll();
    }

    @action selectResult(item) {
        if (item.kind === 'order') {
            this.clearSearch();
            return this.router.transitionTo('console.fleet-ops.operations.orders.index.details', item.id);
        }
        if (typeof item.lat === 'number' && typeof item.lng === 'number') {
            this.filter = 'all';
            this.leafletMap?.flyTo([item.lat, item.lng], 16, { duration: 0.6 });
        }
        this.clearSearch();
    }

    @action zoomIn() {
        this.leafletMap?.zoomIn();
    }

    @action zoomOut() {
        this.leafletMap?.zoomOut();
    }
}
