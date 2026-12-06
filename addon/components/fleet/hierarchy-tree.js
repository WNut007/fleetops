import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { debug } from '@ember/debug';
import { enumLabel } from '../../helpers/enum-label';

const FILTER_ALL = 'all';
const FILTER_DRIVERS = 'drivers';
const FILTER_VEHICLES = 'vehicles';
const FILTER_ONLINE = 'online';

export default class FleetHierarchyTreeComponent extends Component {
    @service intl;
    @service store;

    @tracked expandedFleetIds = new Set();
    @tracked query = '';
    @tracked activeFilter = FILTER_ALL;
    @tracked loadedDriversByFleetKey = {};
    @tracked loadedVehiclesByFleetKey = {};
    loadingDriverFleetKeys = new Set();
    loadingVehicleFleetKeys = new Set();

    constructor() {
        super(...arguments);
        this.expandedFleetIds = new Set(this.initialExpandedFleetIds);
    }

    get filters() {
        return [
            { id: FILTER_ALL, label: this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.all') },
            { id: FILTER_DRIVERS, label: this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.drivers') },
            { id: FILTER_VEHICLES, label: this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.vehicles') },
            { id: FILTER_ONLINE, label: this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.online') },
        ];
    }

    get rootFleet() {
        return this.args.fleet;
    }

    get fleets() {
        return this.rootFleet ? [this.rootFleet] : [];
    }

    get normalizedQuery() {
        return String(this.query ?? '')
            .trim()
            .toLowerCase();
    }

    get hasQuery() {
        return this.normalizedQuery.length > 0;
    }

    get hasActiveFilter() {
        return this.activeFilter !== FILTER_ALL;
    }

    get hasControlsApplied() {
        return this.hasQuery || this.hasActiveFilter;
    }

    get hasHierarchyResources() {
        return this.fleets.some((fleet) => this.fleetHasChildren(fleet));
    }

    get allFleetNodesExpanded() {
        const fleetKeys = this.collectFleetKeys(this.fleets);

        return fleetKeys.length > 0 && fleetKeys.every((key) => this.expandedFleetIds.has(key));
    }

    get expandCollapseIcon() {
        return this.allFleetNodesExpanded ? 'arrows-in' : 'arrows-out';
    }

    get expandCollapseHelpText() {
        return this.allFleetNodesExpanded
            ? this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.collapse-all')
            : this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.expand-all');
    }

    get visibleRows() {
        if (this.hasControlsApplied) {
            return this.buildFilteredFleetRows(this.fleets);
        }

        return this.buildFleetRows(this.fleets);
    }

    /** A fleet with nothing in it shows the empty state, not a lone team row. */
    get showRows() {
        return this.visibleRows.length > 0 && (this.hasHierarchyResources || this.hasControlsApplied);
    }

    get emptyTitle() {
        if (this.hasControlsApplied) {
            return this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.no-matching-resources');
        }

        return this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.no-fleet-resources-assigned');
    }

    get emptyDescription() {
        if (this.hasControlsApplied) {
            return this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.clear-the-current-search-or-filter');
        }

        return this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.assign-drivers-or-vehicles-to-make');
    }

    get initialExpandedFleetIds() {
        return this.fleets.flatMap((fleet) => {
            const key = this.fleetKey(fleet);
            const childKeys = this.fleetSubfleets(fleet)
                .map((subfleet) => this.fleetKey(subfleet))
                .filter(Boolean);

            return [key, ...childKeys].filter(Boolean);
        });
    }

    resourceArray(resources) {
        if (!resources) {
            return [];
        }

        if (typeof resources.toArray === 'function') {
            return resources.toArray();
        }

        return Array.isArray(resources) ? resources : [];
    }

    @action displayName(resource) {
        return resource?.displayName ?? resource?.display_name ?? resource?.name ?? resource?.public_id ?? 'Unnamed resource';
    }

    fleetKey(fleet) {
        return String(fleet?.id ?? fleet?.uuid ?? fleet?.public_id ?? fleet?.name ?? '');
    }

    fleetSubfleets(fleet) {
        return this.sortByName(this.resourceArray(fleet?.subfleets));
    }

    @action fleetSubfleetCount(fleet) {
        return this.fleetSubfleets(fleet).length;
    }

    fleetDrivers(fleet) {
        const embeddedDrivers = this.resourceArray(fleet?.drivers);

        if (embeddedDrivers.length) {
            return this.sortOnlineFirst(embeddedDrivers);
        }

        return this.sortOnlineFirst(this.loadedDriversByFleetKey[this.fleetKey(fleet)] ?? []);
    }

    fleetVehicles(fleet) {
        const embeddedVehicles = this.resourceArray(fleet?.vehicles);

        if (embeddedVehicles.length) {
            return this.sortOnlineFirst(embeddedVehicles);
        }

        return this.sortOnlineFirst(this.loadedVehiclesByFleetKey[this.fleetKey(fleet)] ?? []);
    }

    fleetDriverCount(fleet) {
        return Number(fleet?.drivers_count ?? fleet?.driver_count ?? this.fleetDrivers(fleet).length ?? 0);
    }

    fleetVehicleCount(fleet) {
        return Number(fleet?.vehicles_count ?? fleet?.vehicle_count ?? this.fleetVehicles(fleet).length ?? 0);
    }

    fleetOnlineDriverCount(fleet) {
        return Number(fleet?.drivers_online_count ?? this.fleetDrivers(fleet).filter((driver) => driver?.online).length ?? 0);
    }

    fleetOnlineVehicleCount(fleet) {
        return Number(fleet?.vehicles_online_count ?? this.fleetVehicles(fleet).filter((vehicle) => vehicle?.online).length ?? 0);
    }

    /** "คนขับออนไลน์ 0/1 · รถออนไลน์ 0/0 · Fleet ย่อย 0" (9b-2 hier.png: moved out of the right side). */
    @action fleetSubtitle(fleet) {
        return [
            this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.value-value2-drivers-online-value3-value4', {
                value: this.fleetOnlineDriverCount(fleet),
                value2: this.fleetDriverCount(fleet),
                value3: this.fleetOnlineVehicleCount(fleet),
                value4: this.fleetVehicleCount(fleet),
            }),
            this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.subfleet-count', { count: this.fleetSubfleetCount(fleet) }),
        ].join(' · ');
    }

    /** Team badge "{online}/{pairs} คู่" (one pair per driver); green only when every pair is online. */
    @action fleetPairBadge(fleet) {
        const { pairs } = this.fleetMembers(fleet);
        const online = pairs.filter((member) => member.online).length;
        const total = pairs.length;
        return { label: this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.pair-badge', { online, total }), allOnline: total > 0 && online === total };
    }

    /** Driver status as a readable tag ("ว่าง", not the raw "available"). */
    @action driverStatusLabel(driver) {
        const status = String(driver?.status ?? '').toLowerCase();
        if (!status) return '';
        const key = `fleetops-ui.js.components.fleet.hierarchy-tree.driver-status.${status}`;
        return this.intl.exists(key) ? this.intl.t(key) : enumLabel(this.intl, 'status', status);
    }

    @action driverSubtitle(driver) {
        return driver?.vehicle_name || this.intl.t('fleetops-ui.js.components.fleet.hierarchy-tree.no-vehicle');
    }

    @action vehicleSubtitle(vehicle) {
        return [vehicle?.plate_number, vehicle?.driver_name].filter(Boolean).join(' · ');
    }

    /** The vehicle a driver drives (driver.vehicle_uuid, no DB change). */
    driverVehicleId(driver) {
        const read = (key) => (typeof driver?.get === 'function' ? driver.get(key) : driver?.[key]);
        return read('vehicle_uuid') ?? read('vehicle')?.id ?? null;
    }

    resourceIds(resource) {
        return [resource?.id, resource?.uuid, resource?.public_id].filter(Boolean).map(String);
    }

    /**
     * A team's members as pairs (same rules as the live-map fleet tree): one per driver with the vehicle they drive
     * (a team vehicle, else only the driver's vehicle name), then team vehicles nobody in the team drives.
     */
    fleetMembers(fleet) {
        const vehicles = this.fleetVehicles(fleet);
        const used = new Set();
        const pairs = this.fleetDrivers(fleet).map((driver) => {
            const vehicleId = this.driverVehicleId(driver);
            const vehicle = vehicleId ? vehicles.find((v) => this.resourceIds(v).includes(String(vehicleId))) : null;
            if (vehicle) this.resourceIds(vehicle).forEach((id) => used.add(id));
            return { driver, vehicle: vehicle ?? null, vehicleName: vehicle ? this.displayName(vehicle) : driver?.vehicle_name || null, online: Boolean(driver?.online) };
        });
        const ordered = [...pairs.filter((p) => p.vehicleName && p.online), ...pairs.filter((p) => p.vehicleName && !p.online), ...pairs.filter((p) => !p.vehicleName)];
        const loneVehicles = vehicles.filter((vehicle) => !this.resourceIds(vehicle).some((id) => used.has(id))).map((vehicle) => ({ vehicle }));
        return { pairs: ordered, loneVehicles };
    }

    /** Member rows of a team for the active filter: ทั้งหมด / คนขับ (pairs) / รถ (members with a vehicle) / ออนไลน์. */
    memberRows(fleet, depth, matches = null) {
        const { pairs, loneVehicles } = this.fleetMembers(fleet);
        const keep = (member) => {
            if (this.activeFilter === FILTER_DRIVERS && !member.driver) return false;
            if (this.activeFilter === FILTER_VEHICLES && !(member.vehicle || member.vehicleName)) return false;
            if (this.activeFilter === FILTER_ONLINE && !member.online) return false;
            return !matches || matches(member);
        };
        return [...pairs.filter(keep).map((member) => this.pairRow(member, depth)), ...loneVehicles.filter(keep).map((member) => this.vehicleRow(member.vehicle, depth))];
    }

    memberMatches(member) {
        return (member.driver && this.driverMatches(member.driver)) || (member.vehicle && this.vehicleMatches(member.vehicle)) || this.resourceMatches({}, [], [member.vehicleName]);
    }

    pairRow(member, depth) {
        return {
            type: 'pair',
            key: `pair:${member.driver?.id ?? member.driver?.uuid ?? member.driver?.public_id ?? this.displayName(member.driver)}`,
            driver: member.driver,
            vehicle: member.vehicle,
            vehicleName: member.vehicleName,
            online: member.online,
            depth,
            depthClass: this.depthClass(depth),
        };
    }

    @action fleetHasChildren(fleet) {
        return this.fleetSubfleets(fleet).length > 0 || this.fleetDriverCount(fleet) > 0 || this.fleetVehicleCount(fleet) > 0;
    }

    @action isFleetExpanded(fleet) {
        return this.expandedFleetIds.has(this.fleetKey(fleet));
    }

    buildFleetRows(fleets = [], depth = 0) {
        return fleets.flatMap((fleet) => {
            const rows = [this.fleetRow(fleet, depth)];

            if (!this.isFleetExpanded(fleet)) {
                return rows;
            }

            rows.push(...this.childRows(fleet, depth + 1));

            return rows;
        });
    }

    buildFilteredFleetRows(fleets = [], depth = 0) {
        return fleets.flatMap((fleet) => {
            const fleetMatches = this.fleetMatches(fleet);
            const childDepth = depth + 1;
            const subfleetRows = this.buildFilteredFleetRows(this.fleetSubfleets(fleet), childDepth);
            // a pair stays together: it matches on its driver or its vehicle
            const memberRows = this.memberRows(fleet, childDepth, this.hasQuery ? (member) => this.memberMatches(member) : null);

            if (fleetMatches) {
                return [this.fleetRow(fleet, depth), ...this.childRows(fleet, childDepth, true)];
            }

            if (!subfleetRows.length && !memberRows.length) {
                return [];
            }

            return [this.fleetRow(fleet, depth), ...subfleetRows, ...memberRows];
        });
    }

    childRows(fleet, depth, forceExpanded = false) {
        const rows = [];

        this.fleetSubfleets(fleet).forEach((subfleet) => {
            if (forceExpanded) {
                rows.push(this.fleetRow(subfleet, depth), ...this.childRows(subfleet, depth + 1, true));
            } else {
                rows.push(...this.buildFleetRows([subfleet], depth));
            }
        });

        rows.push(...this.memberRows(fleet, depth));

        return rows;
    }

    fleetRow(fleet, depth) {
        return {
            type: 'fleet',
            key: `fleet:${this.fleetKey(fleet)}`,
            fleet,
            depth,
            depthClass: this.depthClass(depth),
        };
    }

    vehicleRow(vehicle, depth) {
        return {
            type: 'vehicle',
            key: `vehicle:${vehicle?.id ?? vehicle?.uuid ?? vehicle?.public_id ?? this.displayName(vehicle)}`,
            vehicle,
            depth,
            depthClass: this.depthClass(depth),
        };
    }

    depthClass(depth) {
        return `fleet-hierarchy-tree-row-depth-${Math.min(Number(depth) || 0, 5)}`;
    }

    fleetMatches(fleet) {
        return this.resourceMatches(fleet, ['name', 'public_id', 'slug']);
    }

    driverMatches(driver) {
        return this.resourceMatches(driver, ['displayName', 'display_name', 'name', 'public_id', 'phone', 'vehicle_name'], [this.driverStatusLabel(driver)]);
    }

    vehicleMatches(vehicle) {
        return this.resourceMatches(vehicle, ['displayName', 'display_name', 'name', 'public_id', 'driver_name', 'plate_number', 'vin']);
    }

    resourceMatches(resource, fields = [], extraValues = []) {
        if (!this.hasQuery) {
            return true;
        }

        const values = [...fields.map((field) => resource?.[field]), ...extraValues];

        return values.filter(Boolean).some((value) => String(value).toLowerCase().includes(this.normalizedQuery));
    }

    sortOnlineFirst(resources = []) {
        return [...resources].sort((a, b) => {
            const onlineSort = Number(Boolean(b?.online)) - Number(Boolean(a?.online));

            if (onlineSort !== 0) {
                return onlineSort;
            }

            return String(this.displayName(a)).localeCompare(String(this.displayName(b)));
        });
    }

    sortByName(resources = []) {
        return [...resources].sort((a, b) => String(this.displayName(a)).localeCompare(String(this.displayName(b))));
    }

    @action toggleFleet(fleet) {
        const key = this.fleetKey(fleet);
        const expandedFleetIds = new Set(this.expandedFleetIds);
        const willExpand = !expandedFleetIds.has(key);

        if (!willExpand) {
            expandedFleetIds.delete(key);
        } else {
            expandedFleetIds.add(key);
        }

        this.expandedFleetIds = expandedFleetIds;

        if (willExpand) {
            this.loadFleetResources(fleet);
        }
    }

    @action expandAll() {
        this.expandedFleetIds = new Set(this.collectFleetKeys(this.fleets));
        this.loadVisibleFleetResources();
    }

    @action collapseAll() {
        this.expandedFleetIds = new Set(this.fleets.map((fleet) => this.fleetKey(fleet)).filter(Boolean));
    }

    @action toggleExpandCollapseAll() {
        if (this.allFleetNodesExpanded) {
            this.collapseAll();
        } else {
            this.expandAll();
        }
    }

    collectFleetKeys(fleets = []) {
        return fleets.flatMap((fleet) => [this.fleetKey(fleet), ...this.collectFleetKeys(this.fleetSubfleets(fleet))].filter(Boolean));
    }

    visibleFleets(fleets = this.fleets) {
        return fleets.flatMap((fleet) => {
            if (!this.isFleetExpanded(fleet)) {
                return [fleet];
            }

            return [fleet, ...this.visibleFleets(this.fleetSubfleets(fleet))];
        });
    }

    @action loadVisibleFleetResources() {
        this.visibleFleets().forEach((fleet) => this.loadFleetResources(fleet));
    }

    loadFleetResources(fleet) {
        if (!fleet) {
            return;
        }

        if (!this.fleetDrivers(fleet).length && this.fleetDriverCount(fleet) > 0) {
            this.loadFleetDrivers(fleet);
        }

        if (!this.fleetVehicles(fleet).length && this.fleetVehicleCount(fleet) > 0) {
            this.loadFleetVehicles(fleet);
        }
    }

    async loadFleetDrivers(fleet) {
        const key = this.fleetKey(fleet);

        if (!key || this.loadingDriverFleetKeys.has(key) || this.loadedDriversByFleetKey[key]) {
            return;
        }

        this.loadingDriverFleetKeys.add(key);

        try {
            const drivers = await this.store.query('driver', { fleet: fleet.id, limit: -1 });
            this.loadedDriversByFleetKey = {
                ...this.loadedDriversByFleetKey,
                [key]: this.resourceArray(drivers),
            };
        } catch (error) {
            debug(`Unable to load hierarchy drivers for fleet ${key}: ${error.message}`);
        } finally {
            this.loadingDriverFleetKeys.delete(key);
        }
    }

    async loadFleetVehicles(fleet) {
        const key = this.fleetKey(fleet);

        if (!key || this.loadingVehicleFleetKeys.has(key) || this.loadedVehiclesByFleetKey[key]) {
            return;
        }

        this.loadingVehicleFleetKeys.add(key);

        try {
            const vehicles = await this.store.query('vehicle', { fleet: fleet.id, limit: -1 });
            this.loadedVehiclesByFleetKey = {
                ...this.loadedVehiclesByFleetKey,
                [key]: this.resourceArray(vehicles),
            };
        } catch (error) {
            debug(`Unable to load hierarchy vehicles for fleet ${key}: ${error.message}`);
        } finally {
            this.loadingVehicleFleetKeys.delete(key);
        }
    }

    @action updateQuery(event) {
        this.query = event.target.value;
    }

    @action clearFilters() {
        this.query = '';
        this.activeFilter = FILTER_ALL;
    }

    @action setFilter(filter) {
        this.activeFilter = filter;
    }

    @action viewFleet(fleet) {
        if (typeof this.args.onViewFleet === 'function') {
            return this.args.onViewFleet(fleet);
        }
    }

    @action viewDriver(driver) {
        if (typeof this.args.onViewDriver === 'function') {
            return this.args.onViewDriver(driver);
        }
    }

    @action viewVehicle(vehicle) {
        if (typeof this.args.onViewVehicle === 'function') {
            return this.args.onViewVehicle(vehicle);
        }
    }

    @action assignDriver(fleet) {
        if (typeof this.args.onAssignDriver === 'function') {
            return this.args.onAssignDriver(fleet);
        }
    }

    @action assignVehicle(fleet) {
        if (typeof this.args.onAssignVehicle === 'function') {
            return this.args.onAssignVehicle(fleet);
        }
    }

    @action calculateDropdownLeftPosition(trigger, content) {
        const triggerRect = trigger.getBoundingClientRect();
        const contentRect = content?.getBoundingClientRect?.();
        const contentWidth = contentRect?.width || 224;

        return {
            style: {
                position: 'fixed',
                marginTop: '0px',
                left: triggerRect.left - triggerRect.width / 2 - contentWidth - 9,
                top: triggerRect.top - triggerRect.height / 2 + 5,
            },
        };
    }
}
