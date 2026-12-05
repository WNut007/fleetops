import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { task, timeout } from 'ember-concurrency';

/**
 * Filter chips (review fix 7.3). Single-select, combined with the search box, client-side only (no refetch).
 *   รถที่ว่าง:    ทั้งหมด / ว่าง (status available) / ไม่มีคนขับ (no driver assigned)
 *   คนขับที่ว่าง: ทั้งหมด / ว่าง (no current job, not off duty) / ไม่มีรถ (no vehicle assigned)
 */
export const VEHICLE_CHIPS = ['all', 'available', 'no-driver'];
export const DRIVER_CHIPS = ['all', 'available', 'no-vehicle'];

/** The vehicle's driver id without touching the async relationship proxy (`v.driver.id` is undefined on a proxy). */
export function vehicleHasDriver(vehicle) {
    let id = null;
    try {
        id = typeof vehicle?.belongsTo === 'function' ? vehicle.belongsTo('driver').id() : null;
    } catch {
        id = null;
    }
    return Boolean(id || vehicle?.driver_uuid || vehicle?.driver_name);
}

export function vehicleIsAvailable(vehicle) {
    return String(vehicle?.status ?? '').toLowerCase() === 'available';
}

export function driverHasVehicle(driver) {
    return Boolean(driver?.vehicle_uuid || driver?.vehicle_id || driver?.vehicle_name);
}

export function driverIsAvailable(driver) {
    const status = String(driver?.status ?? '').toLowerCase();
    const busy = Boolean(driver?.current_job_uuid || driver?.current_job_id);
    return !busy && !['inactive', 'suspended', 'off-duty', 'off_duty', 'offline-disabled'].includes(status);
}

const VEHICLE_TESTS = { all: () => true, available: vehicleIsAvailable, 'no-driver': (v) => !vehicleHasDriver(v) };
const DRIVER_TESTS = { all: () => true, available: driverIsAvailable, 'no-vehicle': (d) => !driverHasVehicle(d) };

/**
 * Orchestrator::ResourcePanel
 *
 * Right panel of the Orchestrator Workbench. Shows available vehicles
 * and drivers in separate tabs with search and filter. Used pre-run to
 * select resources for targeted allocation runs.
 *
 * @arg vehicles              - Array of available vehicles
 * @arg drivers               - Array of available drivers
 * @arg selectedVehicleIds    - Set of selected vehicle public_ids
 * @arg selectedDriverIds     - Set of selected driver public_ids
 * @arg onToggleVehicle       - Action(vehicle)
 * @arg onToggleDriver        - Action(driver)
 * @arg onClearVehicles       - Action
 * @arg onClearDrivers        - Action
 */
export default class OrchestratorResourcePanelComponent extends Component {
    @service intl;
    @tracked activeTab = 'vehicles';
    @tracked vehicleSearch = '';
    @tracked vehicleFilter = 'all';
    @tracked driverSearch = '';
    @tracked driverFilter = 'all';

    @action setTab(tab) {
        this.activeTab = tab;
    }

    /** Search boxes apply 300 ms after typing stops (review fix 7.5); typing again restarts the wait. */
    @task({ restartable: true }) *applySearch(prop, value) {
        yield timeout(value ? 300 : 0);
        this[prop] = value;
    }

    @action onVehicleSearchInput(event) {
        this.applySearch.perform('vehicleSearch', event.target.value);
    }

    @action setVehicleFilter(filter) {
        this.vehicleFilter = filter;
    }

    @action onDriverSearchInput(event) {
        this.applySearch.perform('driverSearch', event.target.value);
    }

    @action setDriverFilter(filter) {
        this.driverFilter = filter;
    }

    /** Search only (the chips are applied on top, so each chip can show its own count). */
    get searchedVehicles() {
        let vehicles = this.args.vehicles ?? [];

        if (this.vehicleSearch) {
            const q = this.vehicleSearch.toLowerCase();
            vehicles = vehicles.filter(
                (v) =>
                    v.display_name?.toLowerCase().includes(q) ||
                    v.plate_number?.toLowerCase().includes(q) ||
                    v.call_sign?.toLowerCase().includes(q) ||
                    v.driver?.name?.toLowerCase().includes(q)
            );
        }

        return vehicles;
    }

    get filteredVehicles() {
        const test = VEHICLE_TESTS[this.vehicleFilter] ?? VEHICLE_TESTS.all;
        return this.searchedVehicles.filter(test);
    }

    get vehicleChips() {
        const list = this.searchedVehicles;
        return VEHICLE_CHIPS.map((key) => ({
            key,
            label: this.intl.t(`orchestrator.resource-filter.${key}`),
            count: list.filter(VEHICLE_TESTS[key]).length,
            active: this.vehicleFilter === key,
        }));
    }

    get searchedDrivers() {
        let drivers = this.args.drivers ?? [];

        if (this.driverSearch) {
            const q = this.driverSearch.toLowerCase();
            drivers = drivers.filter(
                (d) => d.name?.toLowerCase().includes(q) || d.phone?.toLowerCase().includes(q) || d.email?.toLowerCase().includes(q) || d.vehicle?.display_name?.toLowerCase().includes(q)
            );
        }

        return drivers;
    }

    get filteredDrivers() {
        const test = DRIVER_TESTS[this.driverFilter] ?? DRIVER_TESTS.all;
        return this.searchedDrivers.filter(test);
    }

    get driverChips() {
        const list = this.searchedDrivers;
        return DRIVER_CHIPS.map((key) => ({
            key,
            label: this.intl.t(`orchestrator.resource-filter.${key}`),
            count: list.filter(DRIVER_TESTS[key]).length,
            active: this.driverFilter === key,
        }));
    }

    get selectedVehicleIdsArray() {
        return this.args.selectedVehicleIds?.toArray?.() ?? [...(this.args.selectedVehicleIds ?? [])];
    }

    get selectedDriverIdsArray() {
        return this.args.selectedDriverIds?.toArray?.() ?? [...(this.args.selectedDriverIds ?? [])];
    }

    @action isVehicleSelected(id) {
        return this.args.selectedVehicleIds?.has?.(id) ?? false;
    }

    @action isDriverSelected(id) {
        return this.args.selectedDriverIds?.has?.(id) ?? false;
    }

    @action hasPosition(resource) {
        return resource?.hasInvalidCoordinates === false;
    }

    @action clearAllSelections() {
        this.args.onClearVehicles?.();
        this.args.onClearDrivers?.();
    }
}
