import Component from '@glimmer/component';
import { isArray } from '@ember/array';
import { inject as service } from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { later } from '@ember/runloop';
import { debug } from '@ember/debug';
import { task } from 'ember-concurrency';
import { colorForId, waypointIconHtml } from '../utils/route-colors';
import TrackedIdSet from '../utils/tracked-id-set';

/** Orders are loaded 100 at a time (review fix 7.1); search and filters run on the server over all orders. */
export const ORDER_PAGE_SIZE = 100;

const localDay = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/**
 * OrchestratorWorkbenchComponent
 *
 * The Dispatcher Workbench — primary UI for the Orchestrator module.
 *
 * Layout:
 *   Left panel   — Orchestrator::OrderPool (filterable order list)
 *   Centre        — Leaflet map + optional phase builder panel
 *   Right panel  — Orchestrator::ResourcePanel (pre-run) or
 *                  Orchestrator::PlanViewer (post-run)
 *
 * Modes (via PhaseBuilder):
 *   assign_vehicles — allocate orders to vehicles using VROOM
 *   assign_drivers  — match drivers to vehicles (greedy shift-aware)
 *   optimize_routes — re-sequence stops for minimum distance/time
 *   allocate        — legacy single-pass assign driver+vehicle (default)
 *
 * The workbench delegates rendering of each panel to dedicated sub-components
 * and only owns cross-cutting state: data, plan, selections, map, and phases.
 */
export default class OrchestratorWorkbenchComponent extends Component {
    @service store;
    @service fetch;
    @service notifications;
    @service intl;
    @service modalsManager;
    @service location;
    @service mapManager;
    @service mapSettings;
    @service routeEngine;
    @service('order-allocation') allocationService;

    /** Routing controls added to the map for the current proposed plan. */
    _routingControls = [];

    // ── Data ──────────────────────────────────────────────────────────────────

    /** The loaded pages of the current search/filter (100 per page). */
    @tracked unassignedOrders = [];
    /** How many orders match the current search/filter on the server ("100 จาก 500"). */
    @tracked ordersTotal = null;
    /** Server-side order query: search text, quick chip, advanced filters. */
    @tracked orderQuery = { q: '', filter: 'all', country: null, type: null, status: null, date: null };
    /** The last order load failed: shown inline in the list ("โหลดไม่สำเร็จ · ลองใหม่"). */
    @tracked ordersError = null;
    /** The first order load has finished (skeleton cards only before that). */
    @tracked ordersLoadedOnce = false;
    /** Every order seen this session (loaded pages, selected or planned orders fetched by id), by public_id. */
    _orderIndex = new Map();
    /** Order ids of the run in progress (selection, else every order matching the filters); null between runs. */
    _runOrderIds = null;
    @tracked availableVehicles = [];
    @tracked availableDrivers = [];
    @tracked availableEngines = [];
    /** The engine selected in Orchestrator settings; new phases start with it. */
    @tracked defaultEngine = null;

    // ── Plan state ────────────────────────────────────────────────────────────

    @tracked proposedPlan = null;
    @tracked routeSummaries = {};
    @tracked unassignedAfterRun = [];
    /** Why each order stayed unassigned: [{ order_id, reason, text }] from summary.unassigned_reasons. */
    @tracked unassignedReasons = [];
    /** Set when the server planned with another engine than the one asked for (e.g. VROOM down → greedy). */
    @tracked fallbackPlan = null;
    @tracked orchestratorRunMessage = null;
    @tracked runError = null;
    @tracked isCommitted = false;
    @tracked manualOverrides = {};
    /**
     * Set of phase mode strings that have been executed in the current run.
     * Used to determine grouping/display mode (e.g. show driver when assign_drivers ran).
     */
    @tracked ranPhaseTypes = new Set();

    // ── Phase builder ─────────────────────────────────────────────────────────

    /**
     * User-composed list of phases to execute in sequence.
     * Each phase: { id, mode, label, engine, allocationStrategy, orderStatuses, balanceWorkload,
     *               respectSkills, respectCapacity, returnToDepot, autoCommit }
     */
    @tracked phases = [];

    /** Whether the phase builder panel is visible (replaces old options panel). */
    @tracked showPhaseBuilder = false;

    /** Whether the card fields settings panel is visible. */
    @tracked showCardFieldsSettings = false;

    // ── Configurable card fields ──────────────────────────────────────────────

    /**
     * Loaded from company settings. Shape:
     *   { standard: string[], byConfig: { [configUuid]: string[] }, meta: string[] }
     */
    @tracked cardFields = null;

    // ── UI state ──────────────────────────────────────────────────────────────

    @tracked leftPanelCollapsed = false;
    @tracked rightPanelCollapsed = false;
    @tracked leftPanelWidth = 290;
    @tracked rightPanelWidth = 330;

    // ── Resize state (not tracked — only used during drag) ────────────────────
    _resizing = null;

    // Selection survives loading more, searching and filtering; each id is tracked on its own, so ticking one card
    // re-renders that card only (review fix 7.1).
    selectedOrderIds = new TrackedIdSet();
    selectedVehicleIds = new TrackedIdSet();
    selectedDriverIds = new TrackedIdSet();

    /** Panels mounted once and then only hidden, so reopening them is instant and refetches nothing. */
    @tracked phaseBuilderMounted = false;
    @tracked cardFieldsMounted = false;

    // ── Map ───────────────────────────────────────────────────────────────────

    @tracked mapCenter = { lat: 1.369, lng: 103.8864 };
    @tracked mapZoom = 11;
    @tracked leafletMap = null;

    // ── Drag ──────────────────────────────────────────────────────────────────

    @tracked _draggingOrder = null;

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    constructor() {
        super(...arguments);
        // ── Map center diagnostic ──────────────────────────────────────────────
        // Track whether _centerMapOnOrders() has run so getUserLocation() cannot
        // override it even if it resolves before loadOrders completes.
        this._mapCenteredOnOrders = false;

        const lat = this.location.getLatitude();
        const lng = this.location.getLongitude();
        // eslint-disable-next-line no-console
        debug(`[Orchestrator] constructor: location service initial coords => ${lat}, ${lng}`);
        if (lat != null && lng != null) {
            this.mapCenter = { lat, lng };
        }
        // getUserLocation resolves to browser/IP geolocation — only use it as a
        // fallback when _centerMapOnOrders() has not yet run (i.e. no orders loaded).
        this.location
            .getUserLocation()
            .then(({ latitude, longitude }) => {
                // eslint-disable-next-line no-console
                debug(`[Orchestrator] getUserLocation resolved => ${latitude}, ${longitude} | _mapCenteredOnOrders = ${this._mapCenteredOnOrders}`);
                if (!this._mapCenteredOnOrders) {
                    // eslint-disable-next-line no-console
                    debug('[Orchestrator] applying geolocation as map center (no orders centered yet)');
                    this.mapCenter = { lat: latitude, lng: longitude };
                    if (this.leafletMap?.setView) {
                        this.leafletMap.setView([latitude, longitude], this.mapZoom);
                    }
                } else {
                    // eslint-disable-next-line no-console
                    debug('[Orchestrator] geolocation ignored — map already centered on orders');
                }
            })
            .catch(() => {});
        this.loadData.perform();
        this.loadEngines.perform();
        this.loadCardFields.perform();
    }

    willDestroy() {
        super.willDestroy(...arguments);
        this._mapResizeObserver?.disconnect();
        if (this._onWindowResize) window.removeEventListener('resize', this._onWindowResize);
    }

    // ── Data loading ──────────────────────────────────────────────────────────

    @task *loadData() {
        yield Promise.all([this.loadOrders.perform(), this.loadAvailableVehicles.perform(), this.loadAvailableDrivers.perform()]);
    }

    /**
     * First page of the current query. Restartable: a new search/filter cancels the request in flight, so only the
     * latest result is shown. The dedicated orchestrator/orders endpoint returns the OrchestratorOrderResource (with
     * custom_field_values) and, on the first page, the total that matches.
     */
    @task({ restartable: true }) *loadOrders() {
        this.loadMoreOrders.cancelAll();
        try {
            const result = yield this.fetch.get('fleet-ops/orchestrator/orders', { ...this._orderQueryParams(), offset: 0, with_total: 1 });
            const page = result?.orders ?? [];
            this._remember(page);
            this.unassignedOrders = page;
            this.ordersTotal = typeof result?.total === 'number' ? result.total : page.length;
            this.ordersError = null;
            if (!this._mapCenteredOnOrders) this._centerMapOnOrders();
        } catch (error) {
            this.ordersError = error;
        } finally {
            this.ordersLoadedOnce = true;
        }
    }

    /** "โหลดเพิ่มอีก 100": the next page of the same query, appended (selection and scroll stay). */
    @task({ drop: true }) *loadMoreOrders() {
        try {
            const result = yield this.fetch.get('fleet-ops/orchestrator/orders', { ...this._orderQueryParams(), offset: this.unassignedOrders.length });
            const page = result?.orders ?? [];
            this._remember(page);
            const seen = new Set(this.unassignedOrders.map((o) => o.public_id));
            this.unassignedOrders = [...this.unassignedOrders, ...page.filter((o) => !seen.has(o.public_id))];
            // the server had fewer than it said (orders assigned meanwhile): stop offering more
            if (page.length < ORDER_PAGE_SIZE) this.ordersTotal = this.unassignedOrders.length;
            this.ordersError = null;
        } catch (error) {
            this.ordersError = error;
        }
    }

    /** Fetch orders the client has not loaded (selected on another search, or returned by a run) so the plan can show them. */
    @task *ensureOrders(ids = []) {
        const missing = [...new Set(ids)].filter((id) => id && !this._orderIndex.has(id));
        if (!missing.length) return;
        // 200 ids per request keeps the URL short (a run on every matching order can plan well over 1000)
        for (let i = 0; i < missing.length; i += 200) {
            const chunk = missing.slice(i, i + 200);
            try {
                const result = yield this.fetch.get('fleet-ops/orchestrator/orders', { ids: chunk.join(','), limit: chunk.length });
                this._remember(result?.orders ?? []);
            } catch {
                // the plan still lists the assignment; the card just lacks details
            }
        }
    }

    _remember(orders) {
        for (const order of orders) {
            if (order?.public_id) this._orderIndex.set(order.public_id, order);
        }
    }

    orderById(id) {
        return this._orderIndex.get(id) ?? this.unassignedOrders.find((o) => o.public_id === id);
    }

    _orderQueryParams() {
        const { q, filter, country, type, status, date } = this.orderQuery;
        const params = { unassigned: true, limit: ORDER_PAGE_SIZE };
        if (q) params.q = q;
        if (filter === 'today') params.scheduled_on = localDay(new Date());
        else if (filter && filter !== 'all') params.filter = filter;
        if (date) params.scheduled_on = date;
        if (country) params.country = country;
        if (type) params.type = type;
        if (status) params.status = status;
        return params;
    }

    get hasMoreOrders() {
        return this.ordersTotal !== null && this.unassignedOrders.length < this.ordersTotal;
    }

    /** True while the list reloads for a new search/filter: old cards stay, faded (skeletons only on the first load). */
    get ordersRefreshing() {
        return this.loadOrders.isRunning && this.ordersLoadedOnce;
    }

    @action onOrderQueryChange(patch = {}) {
        this.orderQuery = { ...this.orderQuery, ...patch };
        this.loadOrders.perform();
    }

    @action retryOrders() {
        this.loadOrders.perform();
    }

    @task *loadAvailableVehicles() {
        try {
            const vehicles = yield this.store.query('vehicle', { limit: 300 });
            this.availableVehicles = vehicles.toArray();
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @task *loadAvailableDrivers() {
        try {
            const drivers = yield this.store.query('driver', { limit: 300 });
            this.availableDrivers = drivers.toArray();
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @task *loadEngines() {
        try {
            const result = yield this.fetch.get('fleet-ops/orchestrator/engines');
            this.availableEngines = result?.engines ?? [{ id: 'greedy', name: 'Greedy (built-in)' }];
        } catch {
            this.availableEngines = [{ id: 'greedy', name: 'Greedy (built-in)' }];
        }
        try {
            const settings = yield this.fetch.get('fleet-ops/settings/orchestrator-settings');
            this.defaultEngine = settings?.allocation_engine ?? null;
        } catch {
            this.defaultEngine = null;
        }
    }

    @task *loadCardFields() {
        try {
            const result = yield this.fetch.get('fleet-ops/settings/orchestrator-card-fields').catch(() => null);
            this.cardFields = result?.settings ?? null;
        } catch {
            this.cardFields = null;
        }
    }

    // ── Orchestration ─────────────────────────────────────────────────────────

    /**
     * Run all configured phases in sequence. If no phases are configured,
     * falls back to a single legacy 'allocate' run.
     */
    /**
     * The run button (review round B, user 6 Dec). With ticked orders: run on the selection. With nothing ticked:
     * confirm "รัน Orchestrator กับ N ออเดอร์ที่ตรงตัวกรอง?" and run on EVERY order matching the search/filters (ids
     * from the server), not only the loaded page.
     */
    @action requestRun() {
        if (this.selectedOrderIds.size > 0) {
            this.runOrchestration.perform();
            return;
        }
        const count = this.ordersTotal ?? this.unassignedOrders.length;
        if (!count) {
            this.runOrchestration.perform();
            return;
        }
        this.modalsManager.confirm({
            title: this.intl.t('orchestrator.run-all-confirm', { count: Number(count).toLocaleString('en-US') }),
            body: this.intl.t('orchestrator.run-all-body'),
            acceptButtonText: this.intl.t('orchestrator.run'),
            declineButtonText: this.intl.t('orchestrator.cancel'),
            confirm: (modal) => {
                modal.done();
                this.runOrchestration.perform();
            },
        });
    }

    get runButtonText() {
        const selected = this.selectedOrderIds.size;
        if (selected > 0) return this.intl.t('orchestrator.run-selected', { count: selected.toLocaleString('en-US') });
        return this.phaseCount ? this.intl.t('orchestrator.run-phases', { count: this.phaseCount }) : this.intl.t('orchestrator.run-orchestration');
    }

    /** Every matching order's id for a run with nothing ticked (server-side, same search/filters as the list). */
    @task *_matchingOrderIds() {
        const result = yield this.fetch.get('fleet-ops/orchestrator/orders', { ...this._orderQueryParams(), ids_only: 1 });
        if (result?.capped) {
            this.notifications.warning(this.intl.t('orchestrator.run-all-capped', { count: (result.ids ?? []).length, total: result.total }));
        }
        return result?.ids ?? [];
    }

    @task *runOrchestration() {
        // Clear any routing controls from a previous run before starting a new one
        this._clearRoutingControls();
        this.proposedPlan = null;
        this.isCommitted = false;
        this.manualOverrides = {};
        this.routeSummaries = {};
        this.unassignedAfterRun = [];
        this.unassignedReasons = [];
        this.fallbackPlan = null;
        this.orchestratorRunMessage = null;
        this.runError = null;
        const phasesToRun = this.phases.length > 0 ? this.phases : [this._legacyPhase()];

        // fixed for every phase of this run: the selection, else all orders matching the search/filters
        try {
            this._runOrderIds = this.selectedOrderIds.size > 0 ? this.selectedOrderIds.toArray() : yield this._matchingOrderIds.perform();
        } catch (error) {
            this.runError = error?.message ?? String(error);
            return;
        }
        try {
            yield this._executePhases.perform(phasesToRun);
        } finally {
            this._runOrderIds = null;
        }
    }

    @task *_executePhases(phases) {
        for (const phase of phases) {
            yield this._runSinglePhase.perform(phase);
            // If phase has autoCommit, commit immediately before next phase
            if (phase.autoCommit && this.proposedPlan?.length) {
                // a plan made by the fallback engine is never committed without a person saying so
                if (this.fallbackPlan) {
                    this.notifications.warning(this.intl.t('orchestrator.fallback-auto-commit-paused'), { autoClear: true, clearDuration: 10000 });
                    break;
                }
                yield this.commitPlan.perform();
            }
        }
    }

    @task *_runSinglePhase(phase) {
        // Decided once per run in runOrchestration (selection, else every order matching the filters); a phase run
        // on its own falls back to the selection, else the loaded orders.
        const orderIds = this._runOrderIds ?? (this.selectedOrderIds.size > 0 ? this.selectedOrderIds.toArray() : this.unassignedOrders.map((o) => o.public_id));

        const vehicleIdsFromVehicleTab = [...this.selectedVehicleIds];
        const vehicleIdsFromDriverTab = [...this.selectedDriverIds]
            .map((driverId) => {
                const driver = this.availableDrivers.find((d) => d.public_id === driverId);
                // driver.vehicle is an async belongsTo proxy — use the scalar vehicle_id attr instead
                return driver?.vehicle_id ?? null;
            })
            .filter(Boolean);

        const resolvedVehicleIds = [...new Set([...vehicleIdsFromVehicleTab, ...vehicleIdsFromDriverTab])];
        const vehicleIds = resolvedVehicleIds.length > 0 ? resolvedVehicleIds : this.availableVehicles.map((v) => v.public_id);

        const driverIds = this.selectedDriverIds.size > 0 ? [...this.selectedDriverIds] : null;

        try {
            const payload = {
                order_ids: orderIds,
                vehicle_ids: vehicleIds,
                mode: phase.mode,
                order_statuses: phase.orderStatuses ?? ['created'],
                options: {
                    // Without an explicit engine the server runs the one selected in Orchestrator settings.
                    engine: phase.engine ?? null,
                    allocation_strategy: phase.allocationStrategy ?? 'route_aware',
                    vehicle_packing: phase.vehiclePacking ?? 'minimize_vehicles',
                    balance_workload: phase.balanceWorkload ?? false,
                    respect_skills: phase.respectSkills ?? true,
                    respect_capacity: phase.respectCapacity ?? true,
                    return_to_depot: phase.returnToDepot ?? false,
                },
                // Pass any assignments from prior phases so the server can use
                // them for phase-aware order/vehicle resolution without requiring
                // a DB commit between phases.
                prior_assignments: this.proposedPlan?.length ? this.proposedPlan : [],
            };
            if (driverIds) {
                payload.driver_ids = driverIds;
            }

            const result = yield this.fetch.post('fleet-ops/orchestrator/run', payload);

            // Merge results — later phases can override earlier assignments
            const newAssignments = result.assignments ?? [];
            const existing = this.proposedPlan ?? [];
            const merged = [...existing];
            for (const assignment of newAssignments) {
                const idx = merged.findIndex((a) => a.order_id === assignment.order_id);
                if (idx >= 0) {
                    merged[idx] = { ...merged[idx], ...assignment };
                } else {
                    merged.push(assignment);
                }
            }
            // orders that are not on the loaded pages are fetched so the plan can show them
            yield this.ensureOrders.perform(merged.map((a) => a.order_id));
            this.proposedPlan = merged;
            this.unassignedAfterRun = result.unassigned ?? [];
            this.unassignedReasons = result.summary?.unassigned_reasons ?? [];
            if (result.summary?.requested_engine) {
                this.fallbackPlan = {
                    engine: result.summary.engine ?? null,
                    requestedEngine: result.summary.requested_engine,
                    reason: result.summary.fallback_reason ?? null,
                };
            }
            // Track which phase modes have been executed so the UI can adapt
            // (e.g. group by driver when assign_drivers has run).
            const ranTypes = new Set(this.ranPhaseTypes);
            ranTypes.add(phase.mode);
            this.ranPhaseTypes = ranTypes;
            if (result.message) {
                this.orchestratorRunMessage = result.message;
            }
            // The server substituted another engine (e.g. VROOM unavailable) — say so.
            if (result.warning) {
                this.orchestratorRunMessage = result.warning;
                this.notifications.warning(result.warning, { autoClear: true, clearDuration: 10000 });
            }
            // If the run returned zero assignments, surface the error/message to
            // the user immediately — otherwise the right panel stays blank with
            // no feedback (PlanViewer is only rendered when hasProposedPlan).
            if (!newAssignments.length) {
                const errorMsg = result.message ?? this.intl.t('orchestrator.no-assignments-returned');
                this.runError = errorMsg;
                this.notifications.warning(errorMsg, { autoClear: true, clearDuration: 6000 });
            } else {
                this.runError = null;
            }
            // Fit the map to the full planned route bounds after the plan is set.
            // Deferred so planByVehicle getter has time to recompute first.
            later(this, () => this._drawRoutingControls(), 200);

            // Update route summaries
            const summaries = { ...this.routeSummaries };
            for (const assignment of newAssignments) {
                if (assignment.vehicle_id && !summaries[assignment.vehicle_id]) {
                    summaries[assignment.vehicle_id] = {
                        duration: assignment.route_duration ?? null,
                        distance: assignment.route_distance ?? null,
                    };
                }
            }
            this.routeSummaries = summaries;
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    /**
     * The commit button. A plan from the fallback engine (VROOM asked for, greedy used: straight-line estimates,
     * no road distances) asks first, so it is never committed by mistake.
     */
    @action requestCommit() {
        if (!this.fallbackPlan) {
            return this.commitPlan.perform();
        }
        this.modalsManager.confirm({
            title: this.intl.t('orchestrator.fallback-confirm-title'),
            body: this.intl.t('orchestrator.fallback-confirm-body', {
                engine: this.fallbackPlan.engine ?? '-',
                requested: this.fallbackPlan.requestedEngine,
                reason: this.fallbackPlan.reason ?? '-',
            }),
            acceptButtonText: this.intl.t('orchestrator.fallback-confirm-accept'),
            declineButtonText: this.intl.t('orchestrator.cancel'),
            confirm: (modal) => {
                modal.done();
                this.commitPlan.perform();
            },
        });
    }

    /** Commit the (possibly modified) proposed plan and generate manifests. */
    @task *commitPlan() {
        if (!this.proposedPlan?.length) return;

        const finalAssignments = this.proposedPlan.map((assignment) => {
            const override = this.manualOverrides[assignment.order_id];
            return override ? { ...assignment, ...override } : assignment;
        });

        try {
            const result = yield this.fetch.post('fleet-ops/orchestrator/commit', {
                assignments: finalAssignments,
            });

            this.notifications.success(this.intl.t('orchestrator.committed', { count: result?.committed?.length ?? finalAssignments.length }));
            this.isCommitted = true;
            this.proposedPlan = null;
            this.unassignedAfterRun = [];
            this.unassignedReasons = [];
            this.fallbackPlan = null;
            this.manualOverrides = {};
            this.routeSummaries = {};
            yield this.loadData.perform();
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @action discardPlan() {
        this._clearRoutingControls();
        this.proposedPlan = null;
        this.unassignedAfterRun = [];
        this.unassignedReasons = [];
        this.fallbackPlan = null;
        this.manualOverrides = {};
        this.isCommitted = false;
        this.routeSummaries = {};
        this.orchestratorRunMessage = null;
        this.ranPhaseTypes = new Set();
    }
    @action clearRunError() {
        this.runError = null;
        this.proposedPlan = null;
        this.unassignedAfterRun = [];
        this.orchestratorRunMessage = null;
        this.ranPhaseTypes = new Set();
    }

    // ── Phase management ──────────────────────────────────────────────────────

    @action onPhasesChange(phases) {
        this.phases = phases;
    }

    @action onRunPhases(phases) {
        this.phases = phases;
        this.requestRun();
    }

    _legacyPhase() {
        return {
            id: 'legacy',
            mode: 'allocate',
            label: this.intl.t('fleetops-ui.js.components.orchestrator-workbench.allocate'),
            engine: null,
            allocationStrategy: 'route_aware',
            orderStatuses: ['created'],
            balanceWorkload: false,
            respectSkills: true,
            respectCapacity: true,
            returnToDepot: false,
            autoCommit: false,
        };
    }

    // ── Panel toggles ─────────────────────────────────────────────────────────

    // The map column is flex: 1, so it takes the space a collapsed panel frees; the ResizeObserver set up in
    // onMapLoad then tells Leaflet the new size (review fix 7.2).
    @action toggleLeftPanel() {
        this.leftPanelCollapsed = !this.leftPanelCollapsed;
    }
    @action toggleRightPanel() {
        this.rightPanelCollapsed = !this.rightPanelCollapsed;
    }

    // Opening a menu only flips a flag: the panel renders immediately, nothing is fetched again (review fix 7.1).
    @action togglePhaseBuilder() {
        this.phaseBuilderMounted = true;
        this.showPhaseBuilder = !this.showPhaseBuilder;
        this.showCardFieldsSettings = false;
    }

    @action toggleCardFieldsSettings() {
        this.cardFieldsMounted = true;
        this.showCardFieldsSettings = !this.showCardFieldsSettings;
        this.showPhaseBuilder = false;
    }

    @action onCardFieldsSaved() {
        this.showCardFieldsSettings = false;
        this.loadCardFields.perform();
    }

    // ── Import ────────────────────────────────────────────────────────────────

    @action openImportModal() {
        this.modalsManager.show('modals/orchestrator-import', {
            title: this.intl.t('orchestrator.import-orders'),
            modalClass: 'modal-xl fleetops-order-import',
            modalHeaderClass: 'import-modal-header',
            hideAcceptButton: true,
            onImportComplete: () => this.loadOrders.perform(),
        });
    }

    // ── Run message ───────────────────────────────────────────────────────────

    @action dismissRunMessage() {
        this.orchestratorRunMessage = null;
    }

    // ── Order selection ───────────────────────────────────────────────────────

    @action toggleOrderSelection(order) {
        this.selectedOrderIds.toggle(order.public_id);
    }

    @action clearOrderSelection() {
        this.selectedOrderIds.clear();
    }

    // ── Vehicle selection ─────────────────────────────────────────────────────

    @action toggleVehicleSelection(vehicle) {
        this.selectedVehicleIds.toggle(vehicle.public_id);
    }

    @action clearVehicleSelection() {
        this.selectedVehicleIds.clear();
    }

    // ── Driver selection ──────────────────────────────────────────────────────

    @action toggleDriverSelection(driver) {
        this.selectedDriverIds.toggle(driver.public_id);
    }

    @action clearDriverSelection() {
        this.selectedDriverIds.clear();
        this.selectedVehicleIds.clear();
    }

    // ── Drag-and-drop ─────────────────────────────────────────────────────────

    @action onOrderDragStart(order, event) {
        this._draggingOrder = order;
        event.dataTransfer.setData('text/plain', order.public_id);
        event.dataTransfer.effectAllowed = 'move';
    }

    @action onAssignedOrderDragStart(order, event) {
        this._draggingOrder = order;
        event.dataTransfer.setData('text/plain', order.public_id);
        event.dataTransfer.effectAllowed = 'move';
    }

    @action onDragOver(event) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
    }

    @action onDropOnVehicle(vehicleId, driverId, event) {
        event.preventDefault();
        const orderId = event.dataTransfer.getData('text/plain');
        if (!orderId) return;

        this.manualOverrides = {
            ...this.manualOverrides,
            [orderId]: { vehicle_id: vehicleId, driver_id: driverId, _overridden: true },
        };

        const existingAssignment = this.proposedPlan?.find((a) => a.order_id === orderId);
        if (existingAssignment) {
            this.proposedPlan = this.proposedPlan.map((a) => (a.order_id === orderId ? { ...a, vehicle_id: vehicleId, driver_id: driverId, _overridden: true } : a));
        } else {
            const order = this.orderById(orderId);
            const vehicle = this.availableVehicles.find((v) => v.public_id === vehicleId);
            if (order && vehicle) {
                const newAssignment = {
                    order_id: orderId,
                    vehicle_id: vehicleId,
                    driver_id: driverId,
                    sequence: (this.proposedPlan?.filter((a) => a.vehicle_id === vehicleId).length ?? 0) + 1,
                    _overridden: true,
                };
                this.proposedPlan = [...(this.proposedPlan ?? []), newAssignment];
            }
        }
        this._draggingOrder = null;
    }

    // ── Map ───────────────────────────────────────────────────────────────────

    @action onMapLoad({ target: map }) {
        this.leafletMap = map;
        this._watchMapSize(map);
        this.mapManager.setActiveProvider('leaflet');
        this.mapManager.setMapInstance(map);
        // If orders have already loaded before the map mounted, re-center now
        // using the same fitBounds strategy as _centerMapOnOrders().
        if (this._mapCenteredOnOrders) {
            this._centerMapOnOrders();
        } else {
            map.setView([this.mapCenter.lat, this.mapCenter.lng], this.mapZoom);
        }
    }

    /**
     * Draw one OSRM road-snapped polyline per vehicle group onto the Leaflet map.
     *
     * Instead of using leaflet-routing-machine (which only supports a single
     * routing control per map — see https://github.com/perliedman/leaflet-routing-machine/issues/219)
     * we call the OSRM route/v1 HTTP API directly, decode the encoded polyline
     * geometry, and draw each group's route as a plain L.polyline. This gives us
     * one independent coloured polyline per vehicle group with no interference.
     *
     * Called automatically (deferred 200ms) after a run completes so that
     * planByVehicle has time to recompute first.
     */
    async _drawRoutingControls() {
        this._clearRoutingControls();
        const groups = this.planByVehicle;
        if (!groups.length) return;
        const allLatLngs = [];

        for (const group of groups) {
            const waypoints = group.routeWaypoints;
            if (!waypoints || waypoints.length < 2) continue;
            try {
                const routeHandle = await this.mapManager.addRoutingControl(waypoints, {
                    engine: this.routeEngine.getDisplayEngine('osrm'),
                    suppressMarkers: true,
                    position: false,
                    tag: `orchestrator:${group.vehicle?.public_id ?? group.vehicleId ?? group.vehicle_uuid ?? 'unknown'}`,
                    polylineOptions: {
                        color: group.routeColor,
                        weight: 4,
                        opacity: 0.85,
                    },
                });
                if (!routeHandle?.route?.coordinates?.length) continue;
                this._routingControls.push(routeHandle);
                allLatLngs.push(...routeHandle.route.coordinates);
            } catch {
                // Non-fatal: routing may fail for individual vehicles if OSRM
                // cannot find a route (e.g. ferry-only legs, missing road data)
            }
        }

        // Fit the map to show all drawn routes.
        if (allLatLngs.length >= 2) {
            try {
                this.mapManager.fitBounds(allLatLngs, { padding: [40, 40], maxZoom: 14 });
            } catch {
                // ignore fitBounds errors
            }
        }
    }

    /**
     * Remove all route polylines that were added for the current plan.
     */
    _clearRoutingControls() {
        for (const routeHandle of this._routingControls) {
            try {
                this.mapManager.removeRoutingControl(routeHandle);
            } catch {
                // ignore removal errors
            }
        }
        this._routingControls = [];
    }

    /**
     * Keep Leaflet's size in step with its container: panels collapsing/expanding (after their transition), dragging
     * a panel edge, and window resizes. Centre and zoom stay where they are; no grey strip is left behind.
     */
    _watchMapSize(map) {
        const container = map?.getContainer?.();
        if (!container || this._mapResizeObserver) return;
        let frame = null;
        const refresh = () => {
            if (frame) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                if (this.isDestroying || this.isDestroyed) return;
                map.invalidateSize({ pan: false, debounceMoveend: true });
            });
        };
        if (typeof ResizeObserver === 'function') {
            this._mapResizeObserver = new ResizeObserver(refresh);
            this._mapResizeObserver.observe(container);
        }
        this._onWindowResize = refresh;
        window.addEventListener('resize', refresh);
    }

    _centerMapOnOrders() {
        const orders = this.unassignedOrders;
        if (!orders.length) return;
        // Use _getOrderStops so multi-drop (waypoints) orders are included
        const allStops = orders.flatMap((o) => this._getOrderStops(o));
        const lats = allStops.map((s) => s.lat).filter(Boolean);
        const lngs = allStops.map((s) => s.lng).filter(Boolean);
        if (!lats.length) return;
        // Mark that we have centered on orders so getUserLocation() cannot override.
        this._mapCenteredOnOrders = true;
        // Use fitBounds so the map zooms to show ALL markers regardless of how
        // geographically spread they are. A raw centroid of stops in Sydney,
        // Singapore and Mongolia would land in Brunei — fitBounds avoids this.
        const minLat = Math.min(...lats);
        const maxLat = Math.max(...lats);
        const minLng = Math.min(...lngs);
        const maxLng = Math.max(...lngs);
        // Update mapCenter to the geographic centre of the bounding box so the
        // LeafletMap @lat/@lng args stay in sync.
        const lat = (minLat + maxLat) / 2;
        const lng = (minLng + maxLng) / 2;
        this.mapCenter = { lat, lng };
        if (this.leafletMap) {
            if (lats.length === 1) {
                // Single point — setView with a sensible zoom level.
                this.leafletMap.setView([lat, lng], 14);
            } else {
                // Multiple points — fit the bounding box with padding.
                this.leafletMap.fitBounds(
                    [
                        [minLat, minLng],
                        [maxLat, maxLng],
                    ],
                    { padding: [40, 40], maxZoom: 14 }
                );
            }
        }
    }

    get tileSourceUrl() {
        const isDark = document.documentElement.classList.contains('dark');
        return this.mapSettings.getLeafletTileUrl(isDark ? 'dark' : 'light');
    }

    // ── Computed helpers ──────────────────────────────────────────────────────

    get selectedOrderIdsArray() {
        return [...this.selectedOrderIds];
    }
    get selectedVehicleIdsArray() {
        return [...this.selectedVehicleIds];
    }
    get selectedDriverIdsArray() {
        return [...this.selectedDriverIds];
    }

    get hasProposedPlan() {
        return isArray(this.proposedPlan) && this.proposedPlan.length > 0;
    }

    get hasUnassigned() {
        return this.unassignedAfterRun.length > 0;
    }

    /**
     * True when an assign_drivers phase has been executed in the current run.
     * Used by the plan viewer to show driver as the primary label on route cards
     * and timeline rows instead of vehicle.
     */
    get hasDriverPhase() {
        return this.ranPhaseTypes.has('assign_drivers');
    }

    get planByVehicle() {
        if (!this.proposedPlan?.length) return [];
        const grouped = this._groupByVehicle(this.proposedPlan);
        return Object.entries(grouped).map(([vehicleId, group]) => {
            // Derive a deterministic color from the vehicle public_id so the same
            // vehicle always gets the same color across runs and page refreshes.
            const routeColor = colorForId(group.vehicle?.public_id ?? vehicleId);
            // Build the ordered [[lat, lng], ...] waypoint array for the OSRM route API.
            const routeWaypoints = this._buildRouteWaypoints(group.orders);
            // Annotate each order's stops with sequential letter labels that match
            // the route list card labels (A, B, C…). The route list uses
            // {{@getStopLabel idx}} where idx is the order's 0-based position in
            // group.orders. Each stop within that order gets a sub-label:
            //   - Single-stop orders: just the order letter (A, B, C…)
            //   - Multi-stop orders: order letter + stop number (A1, A2, B1…)
            const annotatedOrders = group.orders.map((item, orderIdx) => {
                const orderLabel = this.getStopLabel(orderIdx);
                const stops = this._getOrderStops(item.order);
                const labelledStops = stops.map((stop, stopIdx) => ({
                    ...stop,
                    // Single-stop orders: use just the letter. Multi-stop: letter + number.
                    label: stops.length === 1 ? orderLabel : `${orderLabel}${stopIdx + 1}`,
                }));
                return {
                    ...item,
                    _labelledStops: labelledStops,
                    // Convenience accessors for the template — avoids needing a
                    // sub/minus helper to compute the last index.
                    _firstStop: labelledStops[0] ?? null,
                    _lastStop: labelledStops[labelledStops.length - 1] ?? null,
                };
            });
            return {
                ...group,
                orders: annotatedOrders,
                routeColor,
                summary: this.routeSummaries[vehicleId] ?? {},
                routeWaypoints,
            };
        });
    }
    /**
     * Build an ordered [[lat, lng], ...] waypoint array for a vehicle's stop list.
     * Starts at the vehicle/driver's current location (if known), then threads
     * through each stop in sequence order. This array is passed directly to
     * leafletMapManager.addRoutingControl() which calls OSRM to draw the actual
     * road path on the map.
     *
     * @param {Array}  orders  - Sorted stop items { order, sequence, arrival }
     * @returns {Array|null}   - [[lat,lng], ...] or null if fewer than 2 valid points
     */
    _buildRouteWaypoints(orders) {
        const points = [];
        // Only include the actual order stop coordinates (pickup + dropoff / waypoints).
        // Do NOT prepend the driver/vehicle current GPS location — that adds an extra
        // OSRM waypoint that is not part of the selected orders and produces incorrect
        // route geometry (e.g. 3 points for a 1-order plan with 2 stops).
        for (const item of orders) {
            const stops = this._getOrderStops(item.order);
            for (const stop of stops) {
                if (stop.lat && stop.lng) {
                    points.push([stop.lat, stop.lng]);
                }
            }
        }
        return points.length >= 2 ? points : null;
    }

    /**
     * Extract { lat, lng } from a place object.
     *
     * Handles multiple serialization formats:
     *   1. GeoJSON Point with type:    { type: 'Point', coordinates: [lng, lat] }
     *   2. GeoJSON Point without type: { coordinates: [lng, lat] }
     *      (LaravelMysqlSpatial SpatialExpression may omit the type field)
     *   3. Ember Data model / plain object with latitude/longitude properties
     *   4. Flat lat/lng on the location object itself
     *   5. Numeric array [lat, lng] (some internal formats)
     *
     * Note: GeoJSON uses [lng, lat] order, not [lat, lng].
     *
     * @param {Object} place
     * @returns {{ lat: number, lng: number } | null}
     */
    _placeCoords(place) {
        if (!place) return null;
        const loc = place.location;
        if (loc) {
            // GeoJSON Point — with or without the type field.
            // LaravelMysqlSpatial SpatialExpression may serialize without type.
            if (isArray(loc.coordinates) && loc.coordinates.length >= 2) {
                const lng = parseFloat(loc.coordinates[0]);
                const lat = parseFloat(loc.coordinates[1]);
                // Use isFinite to accept 0 as a valid coordinate (not just truthy)
                if (isFinite(lat) && isFinite(lng) && (lat !== 0 || lng !== 0)) {
                    return { lat, lng };
                }
            }
            // Flat lat/lng on the location object itself
            if (loc.lat !== undefined && loc.lng !== undefined) {
                const lat = parseFloat(loc.lat);
                const lng = parseFloat(loc.lng);
                if (isFinite(lat) && isFinite(lng) && (lat !== 0 || lng !== 0)) {
                    return { lat, lng };
                }
            }
            // Numeric array [lat, lng] (some internal formats)
            if (isArray(loc) && loc.length >= 2) {
                const lat = parseFloat(loc[0]);
                const lng = parseFloat(loc[1]);
                if (isFinite(lat) && isFinite(lng) && (lat !== 0 || lng !== 0)) {
                    return { lat, lng };
                }
            }
        }
        // Direct latitude/longitude properties (Ember Data model or plain object)
        const directLat = parseFloat(place.latitude ?? place.lat);
        const directLng = parseFloat(place.longitude ?? place.lng);
        if (isFinite(directLat) && isFinite(directLng) && (directLat !== 0 || directLng !== 0)) {
            return { lat: directLat, lng: directLng };
        }
        return null;
    }

    /**
     * Normalise an order's stops into a flat array of { lat, lng, address, label }
     * regardless of whether the order uses pickup/dropoff or a waypoints array.
     *
     * Works with both plain JSON objects (from orchestrator/orders endpoint) and
     * Ember Data model records. Handles GeoJSON Point location format.
     *
     * - Pickup/dropoff orders: returns [pickup, dropoff] (either may be absent)
     * - Multi-drop orders (payload.waypoints): returns each waypoint's place in
     *   sequence order, labelled by stop number (1, 2, 3…)
     *
     * @param {Object} order
     * @returns {Array<{lat: number, lng: number, address: string, label: string}>}
     */
    _getOrderStops(order) {
        const payload = order?.payload;
        if (!payload) return [];

        // Multi-drop: payload has a non-empty waypoints array and no pickup/dropoff.
        // NOTE: isMultiDrop is an Ember Data computed property and won't exist on
        // plain JSON objects returned by the orchestrator/orders endpoint.
        const waypoints = payload.waypoints;
        const hasWaypoints = isArray(waypoints) && waypoints.length > 0;
        const isMultiDrop = payload.isMultiDrop === true || (hasWaypoints && !payload.pickup && !payload.dropoff);
        if (isMultiDrop && hasWaypoints) {
            const sorted = [...waypoints].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
            return sorted
                .map((wp, idx) => {
                    const place = wp.place ?? wp;
                    const coords = this._placeCoords(place);
                    if (!coords) return null;
                    return { ...coords, address: place.address ?? '', label: String(idx + 1) };
                })
                .filter(Boolean);
        }

        // Standard pickup → dropoff order
        const stops = [];
        const pickup = payload.pickup;
        const dropoff = payload.dropoff;
        const pickupCoords = this._placeCoords(pickup);
        const dropoffCoords = this._placeCoords(dropoff);
        // Shared order-level metadata attached to each stop so the template
        // can render notes, time windows, and POD requirements without
        // needing to traverse back up to the parent order.
        const orderNotes = order?.notes || null;
        const timeWindowStart = order?.time_window_start || order?.scheduled_at || null;
        const timeWindowEnd = order?.time_window_end || null;
        const requiresPod = !!(order?.require_pod ?? order?.meta?.require_pod);
        // Address fallbacks: the orchestrator/orders endpoint may return an empty
        // place.address string. Fall back to order-level pickup_name / dropoff_name
        // fields which are always populated from the API resource.
        if (pickupCoords) {
            const addr = pickup?.address || order?.pickup_name || order?.payload?.pickup?.name || '';
            stops.push({
                ...pickupCoords,
                address: addr,
                label: 'P',
                stopType: 'pickup',
                notes: orderNotes,
                timeWindowStart,
                timeWindowEnd,
                requiresPod,
            });
        }
        if (dropoffCoords) {
            const addr = dropoff?.address || order?.dropoff_name || order?.payload?.dropoff?.name || '';
            stops.push({
                ...dropoffCoords,
                address: addr,
                label: 'D',
                stopType: 'dropoff',
                notes: orderNotes,
                timeWindowStart,
                timeWindowEnd,
                requiresPod,
            });
        }
        return stops;
    }

    /**
     * HBS-callable wrapper around _getOrderStops.
     * Returns a normalised stop array for any order type.
     *
     * @param {Object} order
     * @returns {Array<{lat, lng, address, label}>}
     */
    @action getOrderStops(order) {
        return this._getOrderStops(order);
    }

    /**
     * Build the HTML string for a waypoint marker.
     * Used via the ember-leaflet {{div-icon html=(this.waypointIconHtml ...)}} helper
     * in the HBS template — ember-leaflet's {{div-icon}} constructs the proper
     * L.DivIcon instance, so we only need to return the HTML string here.
     *
     * @param {string} label   - Marker label ("P", "D", or a stop number)
     * @param {string} bgColor - CSS background color
     * @returns {string}
     */
    @action waypointIconHtml(label, bgColor) {
        return waypointIconHtml(label, bgColor);
    }

    /**
     * Return a letter label (A, B, C, ...) for a stop at the given 0-based index.
     * Matches the labels shown on the map markers so the user can cross-reference
     * the route list with the map easily.
     *
     * @param {number} index - 0-based stop index
     * @returns {string} e.g. 'A', 'B', 'C', ..., 'Z', 'AA', 'AB', ...
     */
    @action getStopLabel(index) {
        const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
        let label = '';
        let n = index;
        do {
            label = alphabet[n % 26] + label;
            n = Math.floor(n / 26) - 1;
        } while (n >= 0);
        return label;
    }

    _groupByVehicle(assignments) {
        const groups = {};
        for (const assignment of assignments) {
            const { vehicle_id } = assignment;
            if (!groups[vehicle_id]) {
                const vehicle = this.availableVehicles.find((v) => v.public_id === vehicle_id);
                // vehicle.driver is an async belongsTo proxy — resolve from availableDrivers by driver_id
                const driver = this.availableDrivers.find((d) => d.public_id === assignment.driver_id) ?? this.availableDrivers.find((d) => d.vehicle_id === vehicle_id);
                groups[vehicle_id] = { vehicle, driver, orders: [], profile: null };
            }
            // Road profile the planner used for this vehicle (truck: 6 wheels and up, auto: smaller); one per vehicle.
            groups[vehicle_id].profile ??= assignment.profile ?? null;
            const order = this.orderById(assignment.order_id);
            if (order) {
                groups[vehicle_id].orders.push({
                    order,
                    sequence: assignment.sequence,
                    arrival: assignment.arrival,
                    profile: assignment.profile ?? null,
                    _overridden: assignment._overridden ?? false,
                });
            }
        }
        for (const g of Object.values(groups)) {
            g.orders.sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
        }
        return groups;
    }

    get phaseCount() {
        return this.phases.length;
    }

    // ── Formatters ────────────────────────────────────────────────────────────

    formatDuration(seconds) {
        if (!seconds) return '';
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        return h > 0 ? `${h}h ${m}m` : `${m}m`;
    }

    formatDistance(metres) {
        if (!metres) return '';
        return metres >= 1000 ? `${(metres / 1000).toFixed(1)} km` : `${metres} m`;
    }

    formatUnixTime(unix) {
        if (!unix) return '';
        return new Date(unix * 1000).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
    }
    /**
     * Format an ISO 8601 datetime string as a short HH:MM time.
     * Used to display time_window_start / time_window_end on stop rows.
     *
     * @param {string|null} iso - ISO 8601 string or null
     * @returns {string}
     */
    @action formatIsoTime(iso) {
        if (!iso) return '';
        try {
            return new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
        } catch {
            return '';
        }
    }
    /**
     * Build a compact time-window label from ISO start/end strings.
     * Examples: "09:00", "09:00 – 11:00"
     *
     * @param {string|null} start
     * @param {string|null} end
     * @returns {string}
     */
    @action formatTimeWindow(start, end) {
        const s = this.formatIsoTime(start);
        const e = this.formatIsoTime(end);
        if (s && e && s !== e) return `${s} – ${e}`;
        return s || e || '';
    }

    // ── Panel resize ──────────────────────────────────────────────────────────

    /**
     * Begin dragging the left panel resize handle.
     * Attaches mousemove/mouseup listeners to the document for the duration
     * of the drag so the resize works even when the cursor leaves the handle.
     */
    @action startLeftResize(event) {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = this.leftPanelWidth;

        const onMove = (e) => {
            const delta = e.clientX - startX;
            const next = Math.min(480, Math.max(200, startWidth + delta));
            this.leftPanelWidth = next;
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
        };

        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }

    /**
     * Begin dragging the right panel resize handle.
     * Dragging left increases the panel width (delta is inverted).
     */
    @action startRightResize(event) {
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = this.rightPanelWidth;

        const onMove = (e) => {
            const delta = startX - e.clientX; // inverted: drag left = wider
            const next = Math.min(560, Math.max(240, startWidth + delta));
            this.rightPanelWidth = next;
        };
        const onUp = () => {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            document.body.style.cursor = '';
            document.body.style.userSelect = '';
        };

        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
    }
}
