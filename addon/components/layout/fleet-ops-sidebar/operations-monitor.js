import Component from '@glimmer/component';
import { tracked, cached } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { registerDestructor } from '@ember/destroyable';
import { task } from 'ember-concurrency';
import { SIDEBAR_RENDER_STEP, renderWindow, isNearScrollEnd } from '../../../utils/render-window';

export default class LayoutFleetOpsSidebarOperationsMonitorComponent extends Component {
    @service intl;
    @service abilities;
    @service store;
    @service fetch;
    @service liveMapPrefetch;
    @service universe;
    @service hostRouter;
    @service mapManager;
    @service driverActions;
    @service vehicleActions;
    @service fleetActions;
    @service notifications;
    @service sidebar;

    @tracked activeTab = 'fleets';
    @tracked query = '';
    @tracked fallbackDrivers = [];
    @tracked fallbackVehicles = [];
    @tracked fallbackFleets = [];
    @tracked expandedFleetIds = new Set();
    /** How many rows of the active tab are rendered; grows as the list is scrolled. */
    @tracked renderLimit = SIDEBAR_RENDER_STEP;

    monitorElement;
    listElement;
    resizeObserver;
    resizeFrame;

    constructor() {
        super(...arguments);
        registerDestructor(this, () => this.teardownLayoutObservers());
        this.loadFallbackResources.perform();
        this.listenForChanges();
    }

    get driverSource() {
        return this.liveDrivers.length ? this.liveDrivers : this.fallbackDrivers;
    }

    get vehicleSource() {
        return this.liveVehicles.length ? this.liveVehicles : this.fallbackVehicles;
    }

    get drivers() {
        return this.sortOnlineFirst(this.filterResources(this.driverSource, ['name', 'public_id', 'status']));
    }

    get vehicles() {
        return this.sortOnlineFirst(this.filterResources(this.vehicleSource, ['display_name', 'name', 'public_id', 'status']));
    }

    get fleets() {
        return this.fallbackFleets;
    }

    // Rebuilt only when a fleet, driver, vehicle, the query or the expanded fleets change, not on
    // every render of the sidebar.
    @cached
    get fleetRows() {
        if (this.hasQuery) {
            return this.buildFilteredFleetRows(this.fleets);
        }

        return this.buildFleetRows(this.fleets);
    }

    get visibleDrivers() {
        return renderWindow(this.drivers, this.renderLimit);
    }

    get visibleVehicles() {
        return renderWindow(this.vehicles, this.renderLimit);
    }

    get visibleFleetRows() {
        return renderWindow(this.fleetRows, this.renderLimit);
    }

    get activeRowCount() {
        const rows = this.activeTab === 'fleets' ? this.fleetRows : this.activeResources;
        return rows?.length ?? 0;
    }

    @action handleListScroll(event) {
        if (this.renderLimit < this.activeRowCount && isNearScrollEnd(event.target)) {
            this.renderLimit += SIDEBAR_RENDER_STEP;
        }
    }

    resetRenderWindow() {
        this.renderLimit = SIDEBAR_RENDER_STEP;
        if (this.listElement) {
            this.listElement.scrollTop = 0;
        }
    }

    get hasQuery() {
        return this.query.trim().length > 0;
    }

    get normalizedQuery() {
        return this.query.trim().toLowerCase();
    }

    get liveDrivers() {
        return this.mapManager.livemap?.drivers ?? [];
    }

    get liveVehicles() {
        return this.mapManager.livemap?.vehicles ?? [];
    }

    get onlineDriverCount() {
        return this.driverSource.filter((driver) => driver.online).length;
    }

    get onlineVehicleCount() {
        return this.vehicleSource.filter((vehicle) => vehicle.online).length;
    }

    get driverOnlineSummary() {
        return this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.onlinedrivercount-drivers-online', { onlineDriverCount: this.onlineDriverCount });
    }

    get vehicleOnlineSummary() {
        return this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.onlinevehiclecount-vehicles-online', { onlineVehicleCount: this.onlineVehicleCount });
    }

    get activeResources() {
        return this[this.activeTab] ?? [];
    }

    get emptyMessage() {
        if (this.query) {
            return this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.no-resources-match-this-search-2');
        }

        return this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.no-activetab-available', { activeTab: this.activeTab });
    }

    get emptyState() {
        if (this.hasQuery) {
            return {
                icon: 'magnifying-glass',
                title: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.no-resources-match-this-search'),
                description: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.try-another-driver-vehicle-fleet-public'),
                action: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.clear-filter'),
            };
        }

        const state = {
            drivers: {
                icon: 'id-card',
                title: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.no-drivers-yet'),
                description: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.create-drivers-so-dispatchers-can-assign'),
                action: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.create-driver'),
                permission: 'fleet-ops create driver',
            },
            vehicles: {
                icon: 'truck',
                title: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.no-vehicles-yet'),
                description: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.add-vehicles-to-power-live-map'),
                action: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.create-vehicle'),
                permission: 'fleet-ops create vehicle',
            },
            fleets: {
                icon: 'user-group',
                title: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.no-fleets-yet'),
                description: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.create-fleets-to-organize-drivers-and'),
                action: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.create-fleet'),
                permission: 'fleet-ops create fleet',
            },
        }[this.activeTab];

        // Part 10 (7 Dec): no "Create …" button for a user who may not create (the empty-state text stays).
        if (state?.permission && this.abilities.cannot(state.permission)) {
            return { ...state, action: null };
        }

        return state;
    }

    get tabs() {
        return [
            { id: 'fleets', icon: 'users', label: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.fleets') },
            { id: 'drivers', icon: 'user', label: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.drivers') },
            { id: 'vehicles', icon: 'truck', label: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.vehicles') },
        ];
    }

    filterResources(resources = [], fields = []) {
        const query = this.normalizedQuery;

        if (!query) {
            return resources;
        }

        return resources.filter((resource) => {
            return fields.some((field) =>
                String(resource[field] ?? '')
                    .toLowerCase()
                    .includes(query)
            );
        });
    }

    resourceMatches(resource, fields = [], extraValues = []) {
        const query = this.normalizedQuery;

        if (!query) {
            return true;
        }

        const fieldValues = fields.map((field) => resource?.[field]);

        return [...fieldValues, ...extraValues].some((value) =>
            String(value ?? '')
                .toLowerCase()
                .includes(query)
        );
    }

    displayName(resource) {
        return resource.displayName ?? resource.display_name ?? resource.name ?? resource.public_id;
    }

    subtitle(resource) {
        return resource.vehicle_name ?? resource.driver_name ?? resource.public_id ?? resource.status;
    }

    fleetKey(fleet) {
        return fleet?.id ?? fleet?.uuid ?? fleet?.public_id ?? fleet?.name;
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

    fleetDrivers(fleet) {
        return this.resolveFleetResources(fleet, 'driver');
    }

    fleetVehicles(fleet) {
        return this.resolveFleetResources(fleet, 'vehicle');
    }

    fleetSubfleets(fleet) {
        return this.resourceArray(fleet?.subfleets);
    }

    fleetDriverCount(fleet) {
        return Number(fleet?.drivers_count ?? fleet?.driver_count ?? this.fleetDrivers(fleet).length ?? 0);
    }

    fleetVehicleCount(fleet) {
        return Number(fleet?.vehicles_count ?? fleet?.vehicle_count ?? this.fleetVehicles(fleet).length ?? 0);
    }

    /**
     * Team sub-line (9b-2 fleetpair.png): what the team has or misses — "1 คู่", or
     * "1 คนขับไม่มีรถ · 1 รถไม่มีคนขับ". Counts come from the pairs below.
     */
    @action fleetSubtitle(fleet) {
        const { pairs, driversWithoutVehicle, vehiclesWithoutDriver } = this.fleetMembers(fleet);
        const full = pairs.filter((member) => member.vehicle).length;
        const parts = [];
        if (full) parts.push(this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.pairs-count', { count: full }));
        if (driversWithoutVehicle) parts.push(this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.drivers-without-vehicle', { count: driversWithoutVehicle }));
        if (vehiclesWithoutDriver) parts.push(this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.vehicles-without-driver', { count: vehiclesWithoutDriver }));
        if (!parts.length) parts.push(this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.no-members'));
        return parts.join(' · ');
    }

    /** Team badge: online pairs out of all pairs (one pair per driver), e.g. "1/1 คู่"; green only when all are online. */
    @action fleetOnlineBadge(fleet) {
        const { pairs } = this.fleetMembers(fleet);
        const online = pairs.filter((member) => member.online).length;
        const total = pairs.length;
        return {
            online,
            total,
            label: this.intl.t('fleetops-ui.js.components.layout.fleet-ops-sidebar.operations-monitor.pair-badge', { online, total }),
            anyOnline: online > 0,
            allOnline: total > 0 && online === total,
        };
    }

    /** True when more than one team in the organisation has this name (shown as "ชื่อซ้ำ", nothing is renamed). */
    @action isDuplicateFleetName(fleet) {
        const name = this.fleetNameKey(fleet);
        return Boolean(name) && (this.fleetNameCounts.get(name) ?? 0) > 1;
    }

    fleetNameKey(fleet) {
        return String(fleet?.name ?? '')
            .trim()
            .toLowerCase();
    }

    @cached
    get fleetNameCounts() {
        const counts = new Map();
        const walk = (fleets) =>
            this.resourceArray(fleets).forEach((fleet) => {
                const name = this.fleetNameKey(fleet);
                if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
                walk(this.fleetSubfleets(fleet));
            });
        walk(this.fleets);
        return counts;
    }

    /** The vehicle a driver drives: the driver's own vehicle_uuid (no DB change), else an embedded vehicle. */
    driverVehicleId(driver) {
        const read = (key) => (typeof driver?.get === 'function' ? driver.get(key) : driver?.[key]);
        return read('vehicle_uuid') ?? read('vehicle_id') ?? read('vehicle')?.id ?? null;
    }

    /** vehicle id → the driver who drives it, over every loaded driver (a team vehicle may be driven from another team). */
    @cached
    get driverByVehicleId() {
        const map = new Map();
        this.resourceArray(this.fallbackDrivers).forEach((driver) => {
            const vehicleId = this.driverVehicleId(driver);
            if (!vehicleId) return;
            const vehicle = this.vehicleById.get(String(vehicleId));
            [String(vehicleId), ...(vehicle ? this.resourceIdentifiers(vehicle) : [])].forEach((id) => map.set(id, driver));
        });
        return map;
    }

    /**
     * A team's members as driver + vehicle pairs, in display order: online pairs, offline pairs, drivers without a
     * vehicle, then team vehicles nobody drives. Each pair: { driver, vehicle|null, online } (online = the driver app).
     */
    fleetMembers(fleet) {
        const key = this.fleetKey(fleet);
        const cache = this.fleetMemberCache;
        if (key && cache.has(key)) return cache.get(key);
        const members = this.computeFleetMembers(fleet);
        if (key) cache.set(key, members);
        return members;
    }

    /** Fresh per change of the loaded drivers / vehicles / fleets (the getter reads them, so @cached tracks them). */
    @cached
    get fleetMemberCache() {
        void [this.fallbackDrivers, this.fallbackVehicles, this.fallbackFleets];
        return new Map();
    }

    computeFleetMembers(fleet) {
        const teamVehicles = this.fleetVehicles(fleet);
        const seenVehicles = new Set();
        const seenDrivers = new Set();
        const byName = (a, b) => String(this.displayName(a.driver ?? a.vehicle) ?? '').localeCompare(String(this.displayName(b.driver ?? b.vehicle) ?? ''));
        const pairs = [];
        const addPair = (driver, vehicle) => {
            this.resourceIdentifiers(driver).forEach((id) => seenDrivers.add(id));
            if (vehicle) this.resourceIdentifiers(vehicle).forEach((id) => seenVehicles.add(id));
            pairs.push({ driver, vehicle: vehicle ?? null, online: Boolean(driver?.online) });
        };

        this.fleetDrivers(fleet).forEach((driver) => {
            const vehicleId = this.driverVehicleId(driver);
            const vehicle = vehicleId ? (this.vehicleById.get(String(vehicleId)) ?? teamVehicles.find((v) => this.resourceIdentifiers(v).includes(String(vehicleId)))) : null;
            addPair(driver, vehicle ?? null);
        });

        const lone = [];
        teamVehicles.forEach((vehicle) => {
            const ids = this.resourceIdentifiers(vehicle);
            if (ids.some((id) => seenVehicles.has(id))) return;
            const driver = ids.map((id) => this.driverByVehicleId.get(id)).find(Boolean);
            if (driver && !this.resourceIdentifiers(driver).some((id) => seenDrivers.has(id))) {
                addPair(driver, vehicle);
            } else {
                lone.push({ vehicle });
            }
        });

        const ordered = [
            ...pairs.filter((p) => p.vehicle && p.online).sort(byName),
            ...pairs.filter((p) => p.vehicle && !p.online).sort(byName),
            ...pairs.filter((p) => !p.vehicle).sort(byName),
        ];

        return {
            pairs: ordered,
            loneVehicles: lone.sort(byName),
            driversWithoutVehicle: pairs.filter((p) => !p.vehicle).length,
            vehiclesWithoutDriver: lone.length,
        };
    }

    memberRows(fleet, depth, filter = null) {
        const { pairs, loneVehicles } = this.fleetMembers(fleet);
        const keep = (member) => !filter || filter(member);
        return [
            ...pairs.filter(keep).map((member) => ({ type: 'pair', driver: member.driver, vehicle: member.vehicle, online: member.online, depth })),
            ...loneVehicles.filter(keep).map((member) => ({ type: 'lone-vehicle', vehicle: member.vehicle, depth })),
        ];
    }

    memberMatches(member) {
        return (member.driver && this.driverMatches(member.driver)) || (member.vehicle && this.vehicleMatches(member.vehicle));
    }

    /** "จับคู่": the existing vehicle edit panel, where the driver is picked (permission fleet-ops assign-driver-for vehicle). */
    @action pairVehicle(vehicle, event) {
        event?.stopPropagation?.();
        this.vehicleActions.panel.edit(vehicle, { useDefaultSaveTask: true });
    }

    @action isFleetExpanded(fleet) {
        return this.expandedFleetIds.has(this.fleetKey(fleet));
    }

    @action fleetHasChildren(fleet) {
        return this.fleetSubfleets(fleet).length > 0 || this.fleetDrivers(fleet).length > 0 || this.fleetVehicles(fleet).length > 0;
    }

    buildFleetRows(fleets = [], depth = 0) {
        return fleets.flatMap((fleet) => {
            const rows = [{ type: 'fleet', fleet, depth }];

            if (!this.isFleetExpanded(fleet)) {
                return rows;
            }

            const childDepth = depth + 1;

            this.fleetSubfleets(fleet).forEach((subfleet) => {
                rows.push(...this.buildFleetRows([subfleet], childDepth));
            });

            rows.push(...this.memberRows(fleet, childDepth));

            return rows;
        });
    }

    buildFilteredFleetRows(fleets = [], depth = 0) {
        return fleets.flatMap((fleet) => {
            const fleetMatches = this.fleetMatches(fleet);

            if (fleetMatches) {
                return this.buildExpandedFleetRows(fleet, depth);
            }

            const childDepth = depth + 1;
            const matchingSubfleetRows = this.buildFilteredFleetRows(this.fleetSubfleets(fleet), childDepth);
            // a pair stays together: it matches on its driver or its vehicle
            const matchingMemberRows = this.memberRows(fleet, childDepth, (member) => this.memberMatches(member));

            if (!matchingSubfleetRows.length && !matchingMemberRows.length) {
                return [];
            }

            return [{ type: 'fleet', fleet, depth }, ...matchingSubfleetRows, ...matchingMemberRows];
        });
    }

    buildExpandedFleetRows(fleet, depth = 0) {
        const rows = [{ type: 'fleet', fleet, depth }];
        const childDepth = depth + 1;

        this.fleetSubfleets(fleet).forEach((subfleet) => {
            rows.push(...this.buildExpandedFleetRows(subfleet, childDepth));
        });

        rows.push(...this.memberRows(fleet, childDepth));

        return rows;
    }

    fleetMatches(fleet) {
        return this.resourceMatches(fleet, ['name', 'public_id', 'slug']);
    }

    driverMatches(driver) {
        return this.resourceMatches(driver, ['displayName', 'display_name', 'name', 'public_id', 'status', 'vehicle_name']);
    }

    vehicleMatches(vehicle) {
        return this.resourceMatches(vehicle, ['displayName', 'display_name', 'name', 'public_id', 'status', 'driver_name', 'plate_number', 'vin']);
    }

    collectFleetKeys(fleets = []) {
        return fleets.flatMap((fleet) => {
            const key = this.fleetKey(fleet);
            return [key, ...this.collectFleetKeys(this.fleetSubfleets(fleet))].filter(Boolean);
        });
    }

    sortOnlineFirst(resources = []) {
        return [...resources].sort((a, b) => {
            const onlineSort = Number(Boolean(b.online)) - Number(Boolean(a.online));

            if (onlineSort !== 0) {
                return onlineSort;
            }

            return String(this.displayName(a) ?? '').localeCompare(String(this.displayName(b) ?? ''));
        });
    }

    // Each fleet row looks its drivers and vehicles up here several times per render; build the
    // id map once per resource list instead of on every lookup.
    @cached
    get driverById() {
        return this.resourcesById(this.fallbackDrivers);
    }

    @cached
    get vehicleById() {
        return this.resourcesById(this.fallbackVehicles);
    }

    resourcesById(resources = []) {
        return this.resourceArray(resources).reduce((map, resource) => {
            this.resourceIdentifiers(resource).forEach((id) => map.set(id, resource));

            return map;
        }, new Map());
    }

    resourceIdentifiers(resource) {
        return [resource?.id, resource?.uuid, resource?.public_id].filter(Boolean).map((id) => String(id));
    }

    resolveFleetResources(fleet, type) {
        const embeddedResources = this.resourceArray(fleet?.[`${type}s`]);

        if (embeddedResources.length) {
            return embeddedResources;
        }

        const ids = this.resourceArray(fleet?.[`${type}_ids`]);
        const resources = type === 'driver' ? this.driverById : this.vehicleById;

        return ids.map((id) => resources.get(String(id))).filter(Boolean);
    }

    normalizeMonitorResource(type, resource) {
        if (!resource) {
            return resource;
        }

        try {
            this.store.pushPayload?.(type, { [type]: resource });
        } catch (_) {
            // Keep the monitor usable in tests and older hosts without pushPayload support.
        }

        return this.store.peekRecord?.(type, resource.id) ?? this.store.peekRecord?.(type, resource.public_id) ?? resource;
    }

    listenForChanges() {
        this.universe.on('fleet-ops.driver.saved', () => this.loadFallbackResources.perform());
        this.universe.on('fleet-ops.vehicle.saved', () => this.loadFallbackResources.perform());
        this.universe.on('fleet-ops.fleet.vehicle_assigned', () => this.loadFallbackResources.perform());
        this.universe.on('fleet-ops.fleet.vehicle_unassigned', () => this.loadFallbackResources.perform());
        this.universe.on('fleet-ops.fleet.driver_assigned', () => this.loadFallbackResources.perform());
        this.universe.on('fleet-ops.fleet.driver_unassigned', () => this.loadFallbackResources.perform());
    }

    @action setActiveTab(tab) {
        this.activeTab = tab;
        this.resetRenderWindow();
        this.scheduleListHeightUpdate();
    }

    @action updateQuery(event) {
        this.query = event.target.value;
        this.resetRenderWindow();
        this.scheduleListHeightUpdate();
    }

    @action clearFilter() {
        this.query = '';
        this.resetRenderWindow();
        this.scheduleListHeightUpdate();
    }

    @action performEmptyStateAction() {
        if (this.hasQuery) {
            this.clearFilter();
            return;
        }

        if (this.activeTab === 'drivers') {
            this.driverActions.panel.create();
            return;
        }

        if (this.activeTab === 'vehicles') {
            this.vehicleActions.panel.create();
            return;
        }

        if (this.activeTab === 'fleets') {
            this.fleetActions.panel.create();
        }
    }

    @action registerMonitor(element) {
        this.monitorElement = element;
        this.setupLayoutObservers();
        this.scheduleListHeightUpdate();
    }

    @action registerList(element) {
        this.listElement = element;
        this.scheduleListHeightUpdate();
    }

    setupLayoutObservers() {
        this.teardownLayoutObservers();

        if (typeof window !== 'undefined') {
            window.addEventListener('resize', this.scheduleListHeightUpdate);
        }

        if (typeof ResizeObserver === 'undefined' || !this.monitorElement) {
            return;
        }

        this.resizeObserver = new ResizeObserver(() => this.scheduleListHeightUpdate());
        this.resizeObserver.observe(this.monitorElement);

        const sidebarContentInner = this.monitorElement.closest('.next-sidebar-content-inner');
        const navigator = this.monitorElement.closest('.next-sidebar-navigator');

        if (sidebarContentInner) {
            this.resizeObserver.observe(sidebarContentInner);
        }

        if (navigator) {
            this.resizeObserver.observe(navigator);
        }
    }

    teardownLayoutObservers() {
        if (typeof window !== 'undefined') {
            window.removeEventListener('resize', this.scheduleListHeightUpdate);
        }

        if (this.resizeFrame) {
            cancelAnimationFrame(this.resizeFrame);
            this.resizeFrame = undefined;
        }

        if (this.resizeObserver) {
            this.resizeObserver.disconnect();
            this.resizeObserver = undefined;
        }
    }

    @action scheduleListHeightUpdate() {
        if (typeof requestAnimationFrame === 'undefined') {
            this.updateListHeight();
            return;
        }

        if (this.resizeFrame) {
            cancelAnimationFrame(this.resizeFrame);
        }

        this.resizeFrame = requestAnimationFrame(() => {
            this.resizeFrame = undefined;
            this.updateListHeight();
        });
    }

    updateListHeight() {
        if (!this.listElement || !this.monitorElement) {
            return;
        }

        const boundary = this.listElement.closest('.next-sidebar-content-inner') ?? this.listElement.closest('.next-sidebar-content') ?? this.monitorElement.parentElement;

        if (!boundary) {
            return;
        }

        const listRect = this.listElement.getBoundingClientRect();
        const boundaryRect = boundary.getBoundingClientRect();
        const availableHeight = Math.floor(boundaryRect.bottom - listRect.top - 10);
        const height = Math.max(128, availableHeight);

        this.listElement.style.setProperty('--fleet-ops-operations-monitor-list-height', `${height}px`);
    }

    @action toggleFleet(fleet) {
        const key = this.fleetKey(fleet);
        const expandedFleetIds = new Set(this.expandedFleetIds);

        if (expandedFleetIds.has(key)) {
            expandedFleetIds.delete(key);
        } else {
            expandedFleetIds.add(key);
        }

        this.expandedFleetIds = expandedFleetIds;
    }

    @action calculateDropdownPosition(trigger) {
        const { top, right } = trigger.getBoundingClientRect();

        return {
            style: {
                left: right + window.scrollX,
                top: top + window.scrollY - 4,
            },
        };
    }

    @action viewDriver(driver) {
        this.driverActions.panel.view(driver);
    }

    @action editDriver(driver) {
        this.driverActions.panel.edit(driver, { useDefaultSaveTask: true });
    }

    @action assignOrderToDriver(driver) {
        this.driverActions.assignOrder(driver);
    }

    @action assignVehicleToDriver(driver) {
        this.driverActions.assignVehicle(driver);
    }

    @action deleteDriver(driver) {
        this.driverActions.delete(driver);
    }

    @action viewVehicle(vehicle) {
        this.vehicleActions.panel.view(vehicle);
    }

    @action editVehicle(vehicle) {
        this.vehicleActions.panel.edit(vehicle, { useDefaultSaveTask: true });
    }

    @action deleteVehicle(vehicle) {
        this.vehicleActions.delete(vehicle);
    }

    @action viewFleet(fleet) {
        this.fleetActions.panel.view(fleet);
    }

    @action assignDriverToFleet(fleet) {
        this.fleetActions.assignDriver(fleet);
    }

    @action assignVehicleToFleet(fleet) {
        this.fleetActions.assignVehicle(fleet);
    }

    @action async locateDriver(driver) {
        await this.transitionToLiveMap();
        await this.focusResource(driver, () => this.driverActions.panel.view(driver, { closeOnTransition: true }));
    }

    @action async locateVehicle(vehicle) {
        await this.transitionToLiveMap();
        await this.focusResource(vehicle, () => this.vehicleActions.panel.view(vehicle, { closeOnTransition: true }));
    }

    async transitionToLiveMap() {
        try {
            await this.hostRouter.transitionTo('console.fleet-ops.operations.orders.index', { queryParams: { layout: 'map' } });
        } catch (_) {
            // Keep locate actions usable even if the current transition is already in-flight.
        }
    }

    async focusResource(resource, moveend) {
        if (!resource) {
            return;
        }

        await this.mapManager.waitForMap({ timeoutMs: 8000 });
        this.mapManager.focusResource(resource, 16, {
            paddingBottomRight: [300, 200],
            moveend,
        });
    }

    @task *loadFallbackResources() {
        try {
            const options = { namespace: 'int/v1' };
            const response = yield this.liveMapPrefetch.take('fleet-ops/live/operations-monitor', {}, options) ?? this.fetch.get('fleet-ops/live/operations-monitor', {}, options);
            const drivers = this.resourceArray(response?.drivers).map((driver) => this.normalizeMonitorResource('driver', driver));
            const vehicles = this.resourceArray(response?.vehicles).map((vehicle) => this.normalizeMonitorResource('vehicle', vehicle));
            const fleets = this.resourceArray(response?.fleets).map((fleet) => this.normalizeMonitorFleet(fleet));

            this.fallbackDrivers = drivers;
            this.fallbackVehicles = vehicles;
            this.fallbackFleets = fleets;
            this.expandedFleetIds = new Set(this.collectFleetKeys(this.fallbackFleets));
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    normalizeMonitorFleet(fleet) {
        const normalizedFleet = this.normalizeMonitorResource('fleet', fleet);
        const subfleets = this.resourceArray(fleet?.subfleets).map((subfleet) => this.normalizeMonitorFleet(subfleet));

        if (normalizedFleet?.set) {
            normalizedFleet.set('driver_ids', this.resourceArray(fleet?.driver_ids));
            normalizedFleet.set('vehicle_ids', this.resourceArray(fleet?.vehicle_ids));
            normalizedFleet.set('subfleets', subfleets);

            return normalizedFleet;
        }

        return {
            ...fleet,
            subfleets,
        };
    }
}
