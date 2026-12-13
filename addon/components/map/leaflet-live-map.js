import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action, set } from '@ember/object';
import { isArray } from '@ember/array';
import { debug } from '@ember/debug';
import { guidFor } from '@ember/object/internals';
import { camelize, capitalize, dasherize } from '@ember/string';
import { singularize, pluralize } from 'ember-inflector';
import { all } from 'rsvp';
import { task, timeout } from 'ember-concurrency';
import { next, schedule, join } from '@ember/runloop';
import LiveMapMarkers from '../../utils/live-map-markers';
import vehicleMotionState from '../../utils/vehicle-motion-state';
import buildSearchRouteLayer from '../../utils/search-route-layer';
import getModelName from '@fleetbase/ember-core/utils/get-model-name';
import ensureLeafletPluginsReady, { hasLeafletPluginsReady } from '../../utils/leaflet-plugin-loader';
import { FIT_VEHICLES_MAX_ZOOM, isZoom, positionedBounds } from '../../utils/map-default-view';
import clearOfControls from '../../utils/map-control-clearance';

export default class MapLeafletLiveMapComponent extends Component {
    liveViewportReloadDebounceMs = 300;
    liveViewportResourceLimit = 500;

    @service mapManager;
    @service mapSettings;
    @service leafletMapManager;
    @service leafletLayerVisibilityManager;
    @service leafletContextmenuManager;
    @service resourceContextPanel;
    @service serviceAreaActions;
    @service zoneActions;
    @service placeActions;
    @service vehicleActions;
    @service orderActions;
    @service driverActions;
    @service movementTracker;
    @service geofence;
    @service location;
    @service fetch;
    @service liveMapPrefetch;
    @service abilities;
    @service intl;
    @service universe;
    @service('universe/menu-service') menuService;
    @service geofenceEventBus;
    @service currentUser;
    @service liveConnection;

    /** properties */
    id = guidFor(this);

    /** tracked properties */
    @tracked ready = false;
    @tracked zoom = this.getValidZoom();
    @tracked latitude = this.location.getLatitude();
    @tracked longitude = this.location.getLongitude();
    @tracked contextmenuItems = [];
    @tracked theme = 'light';
    @tracked routes = [];
    @tracked drivers = [];
    @tracked vehicles = [];
    @tracked places = [];
    @tracked leafletPluginsReady = hasLeafletPluginsReady();
    /** Set once the Leaflet map exists; driver/vehicle/place markers are synced from then on. */
    @tracked markersReady = false;
    /** The marker whose card popup is open (click): 'vehicle' | 'driver' | 'place' and its record, rendered into popupElement. */
    @tracked popupType = null;
    @tracked popupRecord = null;
    /** Live map search (phase 3 part 4): status filter of the vehicle markers, and the order picked in the search. */
    @tracked vehicleFilter = 'all';
    @tracked searchRoute = null;
    /** The vehicle the map keeps centred on ("Follow" in the card), until the user drags the map. */
    @tracked followVehicle = null;
    popupElement = document.createElement('div');
    _popup = null;
    _popupLayer = null;
    _followLayer = null;
    markers = null;
    _viewportReloadLocks = new Set();
    /** Layers this map registered with the app-wide services, released in willDestroy. */
    _registeredLayers = new Set();
    /** model -> layer for every `model.leafletLayer` this map set. */
    _layerModels = new Map();
    /** Drivers and vehicles whose movement this map tracks (paused while the map is hidden). */
    _trackedModels = new Set();
    _hidden = false;

    get tileUrl() {
        return this.mapSettings.getLeafletTileUrl(this.theme);
    }

    constructor() {
        super(...arguments);

        // Store bound function reference for proper cleanup
        this._locationUpdateHandler = this.#handleLocationUpdate.bind(this);

        // Listen for location updates from the location service
        this.universe.on('user.located', this._locationUpdateHandler);

        // Ensure we have valid coordinates on initialization
        this.#updateCoordinatesFromLocation();

        if (this.currentUser.companyId) {
            next(this, () => this.geofenceEventBus.subscribe(this.currentUser.companyId));
        } else {
            this._currentUserLoadedHandler = () => next(this, () => this.geofenceEventBus.subscribe(this.currentUser.companyId));
            this.currentUser.on('user.loaded', this._currentUserLoadedHandler);
        }

        // Subscribe to geofence events so the live map can react to boundary crossings
        this._geofenceEnteredHandler = this.#handleGeofenceEntered.bind(this);
        this._geofenceExitedHandler = this.#handleGeofenceExited.bind(this);
        this.universe.on('fleet-ops.geofence.entered', this._geofenceEnteredHandler);
        this.universe.on('fleet-ops.geofence.exited', this._geofenceExitedHandler);

        if (!this.shouldUseGoogleMaps && !this.leafletPluginsReady) {
            this.prepareLeafletPlugins();
        }

        // Socket not delivering (no token, server down): reload drivers and vehicles now and every minute,
        // and once more when it is live again, so markers never stand still without a sign.
        this._unwatchLiveConnection = this.liveConnection.watch(() => this.reloadResourcesInViewport.perform());
    }

    willDestroy() {
        super.willDestroy();
        this._unwatchLiveConnection?.();
        this._unwatchLiveConnection = null;
        if (this._hidden) {
            this.resumeViewportReload('hidden');
            this.movementTracker.resume([...this._trackedModels]);
        }
        this._trackedModels.clear();
        this.markers?.destroy();
        this.markers = null;

        // Clean up event listener using stored reference
        if (this._locationUpdateHandler) {
            this.universe.off('user.located', this._locationUpdateHandler);
            this._locationUpdateHandler = null;
        }
        if (this._currentUserLoadedHandler) {
            this.currentUser.off('user.loaded', this._currentUserLoadedHandler);
            this._currentUserLoadedHandler = null;
        }
        if (this._geofenceEnteredHandler) {
            this.universe.off('fleet-ops.geofence.entered', this._geofenceEnteredHandler);
            this._geofenceEnteredHandler = null;
        }
        if (this._geofenceExitedHandler) {
            this.universe.off('fleet-ops.geofence.exited', this._geofenceExitedHandler);
            this._geofenceExitedHandler = null;
        }
        if (this._viewportReloadHandler && this.map && typeof this.map.off === 'function') {
            this.map.off('moveend', this._viewportReloadHandler);
            this.map.off('zoomend', this._viewportReloadHandler);
            this._viewportReloadHandler = null;
        }
        this.#releaseMap();
    }

    /**
     * Drop every app-wide reference to this map and component. The services below outlive the
     * live map, so anything left in them keeps the old L.Map, its layers and DOM alive (each
     * map <-> table switch used to retain ~20 MB). ember-leaflet calls map.remove() itself.
     * Each reference is only cleared while it still points at this map/component.
     */
    #releaseMap() {
        this._searchRouteLayer?.remove?.();
        this._searchRouteLayer = null;
        const map = this.map;
        if (map && !this.shouldUseGoogleMaps) {
            const layers = this._registeredLayers;
            this.leafletContextmenuManager.removeContextMenusWhere((layer) => layer === map || layers.has(layer));
            if (this.leafletMapManager.map === map) {
                this.leafletLayerVisibilityManager.reset();
            }
            this.leafletMapManager.releaseMap(map);
            this.mapManager.releaseMap(map, this);
            for (const [model, layer] of this._layerModels) {
                if (model && !model.isDestroyed && model.leafletLayer === layer) set(model, 'leafletLayer', null);
            }
            if (map.livemap === this) map.livemap = null;
        } else if (this.mapManager.livemap === this) {
            this.mapManager.setLivemap(null);
        }
        this._registeredLayers.clear();
        this._layerModels.clear();
        if (this.universe.get?.('component:fleet-ops:live-map') === this) {
            this.universe.set('component:fleet-ops:live-map', null);
        }
        this._stopFollowing();
        this._closeCardPopup();
        this.popupElement?.replaceChildren();
        this.map = null;
    }

    @action didLoad({ target: map }) {
        this.#setMap(map);
        this.#createMapContextMenu(map);
        this.trigger('onLoad', ...arguments);
        this.load.perform();
        // Listen for map move/zoom events to trigger viewport-based resource reload
        this._viewportReloadHandler = () => this.reloadResourcesInViewport.perform();
        map.on('moveend', this._viewportReloadHandler);
        map.on('zoomend', this._viewportReloadHandler);
    }

    /**
     * Called when the Google Maps adapter is ready.
     * Mirrors `didLoad` but receives the adapter instance instead of a raw Leaflet map.
     *
     * @param {{ target: * }} event
     */
    @action didLoadGoogleMap({ target: map }) {
        this.#setMapFromAdapter(map);
        this.trigger('onLoad', { target: map });
        this.load.perform();
    }

    /**
     * {{fill-container}} resized the map element (sidebar collapse, window resize, layout changes): let Leaflet
     * re-measure so tiles cover the whole area. Skipped while hidden (0x0); syncHidden re-measures on show.
     */
    @action invalidateMapSize({ width, height } = {}) {
        if (this._hidden || !width || !height) return;
        this.map?.invalidateSize?.({ pan: false });
    }

    /**
     * The orders page keeps the live map mounted while the table or board is shown (display:none).
     * Hidden: no viewport reloads and no marker movement/animation (socket channels stay open).
     * Shown again: resize to the container, reload resumes, markers jump to their newest positions.
     */
    @action syncHidden() {
        const hidden = this.args.isHidden === true;
        if (hidden === this._hidden) return;
        this._hidden = hidden;
        const models = [...this._trackedModels];
        if (hidden) {
            this.suspendViewportReload('hidden');
            this.movementTracker.pause(models);
            return;
        }
        this.resumeViewportReload('hidden');
        if (typeof this.map?.invalidateSize === 'function') {
            this.map.invalidateSize();
        } else {
            this.mapManager.invalidateSize?.();
        }
        this.movementTracker.resume(models);
    }

    suspendViewportReload(lockId = 'default') {
        this._viewportReloadLocks.add(lockId);
    }

    resumeViewportReload(lockId = 'default') {
        this._viewportReloadLocks.delete(lockId);
    }

    get isViewportReloadSuspended() {
        return this._viewportReloadLocks.size > 0;
    }

    @action trigger(name, ...rest) {
        if (typeof this[name] === 'function') {
            this[name](...rest);
        }
        if (typeof this.args[name] === 'function') {
            this.args[name](...rest);
        }
        // Fire as universe event
        const uevent = dasherize(name);
        this.universe.trigger(`fleet-ops.live-map.${uevent}`, ...rest);
    }

    @action didCreateDrawControl(drawControl) {
        this.leafletMapManager.setDrawControl(drawControl);
        this.mapManager.adapter?.setDrawControl?.(drawControl, this.leafletMapManager.drawControlFeatureGroup);
        this.trigger('onDrawControlCreated', ...arguments);
    }

    @action didCreateDrawControlFeatureGroup(featureGroup) {
        this.leafletMapManager.setDrawControlFeatureGroup(featureGroup);
        this.mapManager.adapter?.setDrawControl?.(this.leafletMapManager.drawControl, featureGroup);
        this.trigger('onDrawFeatureGroupCreated', ...arguments);
    }

    /** Add, update or remove markers to match the loaded drivers, vehicles and places (and the status filter). */
    @action syncMarkers() {
        this.markers?.sync({ drivers: this.visibleDrivers, vehicles: this.visibleVehicles, places: this.places });
    }

    /** Vehicles shown under the status filter (ทั้งหมด / กำลังวิ่ง / จอด / ออฟไลน์). */
    get visibleVehicles() {
        const filter = this.vehicleFilter;
        if (filter === 'all') return this.vehicles;
        return (this.vehicles ?? []).filter((vehicle) => vehicleMotionState(vehicle) === filter);
    }

    /** Driver markers belong to "all" only: the status filter is about vehicles. */
    get visibleDrivers() {
        return this.vehicleFilter === 'all' ? this.drivers : [];
    }

    @action setVehicleFilter(filter) {
        this.vehicleFilter = ['all', 'moving', 'parked', 'offline'].includes(filter) ? filter : 'all';
        const record = this.popupRecord;
        if (record && this.popupType === 'vehicle' && !this.visibleVehicles.includes(record)) this._closeCardPopup();
        if (record && this.popupType === 'driver' && this.vehicleFilter !== 'all') this._closeCardPopup();
    }

    /**
     * A result picked in the live map search (Map::Search): fly to a vehicle, driver or place and open its card
     * popup once its marker is loaded (markers load by viewport); an order draws its stops and selects its vehicle.
     */
    focusSearchResult(kind, result) {
        if (!result) return;
        if (kind === 'orders') return this.showSearchOrder(result);
        this.clearSearchRoute();
        const type = { vehicles: 'vehicle', drivers: 'driver', places: 'place' }[kind];
        if (!type) return;
        this._revealType(type, result);
        return this._flyToAndOpen(type, result.uuid, result.location);
    }

    /** Clear a status filter that would hide the picked marker. */
    _revealType(type, result) {
        if (type === 'driver' && this.vehicleFilter !== 'all') this.vehicleFilter = 'all';
        if (type === 'vehicle' && this.vehicleFilter !== 'all' && vehicleMotionState(result) !== this.vehicleFilter) this.vehicleFilter = 'all';
    }

    _flyToAndOpen(type, uuid, location) {
        if (!this.map || !Array.isArray(location)) return;
        const zoom = Math.max(this.map.getZoom?.() ?? 0, 16);
        this.map.flyTo?.(location, zoom, { duration: 0.8 });
        return this.openWhenLoaded.perform(type, uuid);
    }

    /** Wait for the viewport reload after the fly, then open the record's popup (about 3 s at most). */
    @task({ restartable: true }) *openWhenLoaded(type, uuid) {
        yield timeout(900);
        for (let attempt = 0; attempt < 20; attempt++) {
            if (this.reloadResourcesInViewport.isIdle) {
                const records = { vehicle: this.vehicles, driver: this.drivers, place: this.places }[type] ?? [];
                const record = records.find((r) => r?.uuid === uuid || r?.id === uuid);
                if (record && this._layerModels.get(record)) {
                    this._openCardPopup(type, record);
                    return true;
                }
            }
            yield timeout(150);
        }
        return false;
    }

    /** Draw the stops of an order from the search, frame them with its vehicle, and open the vehicle's card. */
    showSearchOrder(order) {
        const L = window.leaflet || window.L;
        this.clearSearchRoute();
        const built = this.map ? buildSearchRouteLayer(L, order, { intl: this.intl }) : null;
        if (built) {
            built.layer.addTo(this.map);
            this._searchRouteLayer = built.layer;
        }
        this.searchRoute = { uuid: order.uuid, label: [order.tracking ?? order.id, order.vehicle?.plate].filter(Boolean).join(' · ') };

        const vehicle = order.vehicle;
        if (vehicle?.uuid && this.vehicleFilter !== 'all') this.vehicleFilter = 'all';

        const bounds = built?.bounds ?? (Array.isArray(vehicle?.location) ? [vehicle.location] : []);
        if (!this.map || bounds.length === 0) return;
        if (bounds.length === 1) {
            this.map.flyTo?.(bounds[0], Math.max(this.map.getZoom?.() ?? 0, 15), { duration: 0.8 });
        } else {
            this.map.flyToBounds?.(bounds, clearOfControls(this.map, { paddingTopLeft: [24, 24], paddingBottomRight: [80, 60], maxZoom: 15, duration: 0.8 }));
        }
        if (vehicle?.uuid && Array.isArray(vehicle.location)) this.openWhenLoaded.perform('vehicle', vehicle.uuid);
    }

    @action clearSearchRoute() {
        this._searchRouteLayer?.remove?.();
        this._searchRouteLayer = null;
        this.searchRoute = null;
    }

    @action onDriverAdded(driver, { target: layer }) {
        this.#setResourceLayer(driver, layer);
        this.#createDriverContextMenu(driver, layer);
        this._trackedModels.add(driver);
        this.movementTracker.track(driver);
        if (this._hidden) this.movementTracker.pause([driver]);
    }

    /** A driver marker click opens the driver card popup; its "View details" opens the driver panel. */
    @action onDriverClicked(driver, event) {
        return this._openCardPopup('driver', driver, event);
    }

    @action onVehicleAdded(vehicle, { target: layer }) {
        this.#setResourceLayer(vehicle, layer);
        this.#createVehicleContextMenu(vehicle, layer);
        this._trackedModels.add(vehicle);
        this.movementTracker.track(vehicle);
        if (this._hidden) this.movementTracker.pause([vehicle]);
    }

    /**
     * A vehicle marker click opens its card (Map::MarkerCard::Vehicle) in a themed popup at the marker; the card's
     * "View details" opens the vehicle drawer as the click did before.
     */
    @action onVehicleClicked(vehicle, event) {
        return this._openCardPopup('vehicle', vehicle, event);
    }

    get popupVehicle() {
        return this.popupType === 'vehicle' ? this.popupRecord : null;
    }

    /** The details panel of each popup type. */
    _panelActions(type) {
        if (type === 'driver') return this.driverActions;
        if (type === 'place') return this.placeActions;
        return this.vehicleActions;
    }

    /**
     * Open the card popup (phase 3 part 2) of a vehicle, driver or place at its marker; one popup at a time, built
     * only now (the card renders into popupElement). Without a Leaflet layer (other adapters) the click still opens
     * the details panel, as before.
     */
    _openCardPopup(type, record, event) {
        const layer = event?.target ?? this._layerModels?.get?.(record) ?? record?.leafletLayer;
        const L = window.leaflet || window.L;
        if (!this.map || !L?.popup || typeof layer?.getLatLng !== 'function') {
            return this.openMapPanel(this._panelActions(type), record);
        }

        this._closeCardPopup();
        layer.closeTooltip?.();
        this.popupType = type;
        this.popupRecord = record;
        this._popupLayer = layer;
        const width = 340;
        this._popup = L.popup({
            className: 'sc-map-card-popup',
            closeButton: false,
            minWidth: width,
            maxWidth: width,
            autoPanPadding: [24, 24],
            offset: [0, type === 'place' ? -10 : -14],
        })
            .setLatLng(layer.getLatLng())
            .setContent(this.popupElement);
        this._popupMoveHandler = () => this._popup?.setLatLng(layer.getLatLng());
        layer.on('move', this._popupMoveHandler);
        this._popup.on('remove', () => join(() => this._onPopupRemoved(record)));
        this._popup.openOn(this.map);
        schedule('afterRender', () => this._popup?.update());
    }

    @action closeCardPopup() {
        this._closeCardPopup();
    }

    /** "Follow": keep the map centred on the vehicle as it moves; stops on drag, on close, or when pressed again. */
    @action toggleFollowVehicle() {
        const vehicle = this.popupVehicle;
        const layer = this._popupLayer;
        if (!vehicle || !layer) return;
        if (this.followVehicle === vehicle) {
            return this._stopFollowing();
        }
        this._stopFollowing();
        this.followVehicle = vehicle;
        this._followLayer = layer;
        this._followHandler = () => this.map?.panTo(layer.getLatLng(), { animate: true });
        this._followDragHandler = () => join(() => this._stopFollowing());
        layer.on('move', this._followHandler);
        this.map?.once('dragstart', this._followDragHandler);
        this.map?.panTo(layer.getLatLng(), { animate: true });
    }

    /** "Route": the vehicle drawer on its position-history tab. */
    @action openVehicleHistory() {
        const vehicle = this.popupVehicle;
        this._closeCardPopup();
        return vehicle ? this.openMapPanel(this.vehicleActions, vehicle, { initialTab: 'positions' }) : null;
    }

    /** "View details" in any card popup: the record's details panel. */
    @action openPopupDetails() {
        const { popupType: type, popupRecord: record } = this;
        this._closeCardPopup();
        return record ? this.openMapPanel(this._panelActions(type), record) : null;
    }

    @action openVehicleOrder(order) {
        const id = order?.id ?? order?.uuid;
        if (!id) return;
        this._closeCardPopup();
        return this.orderActions.transition.view(id);
    }

    /** "Zoom" in the place card: centre on the place, at least street level; the popup stays open. */
    @action zoomToPopupPlace() {
        const layer = this._popupLayer;
        if (!this.map || typeof layer?.getLatLng !== 'function') return;
        this.map.setView(layer.getLatLng(), Math.max(this.map.getZoom?.() ?? 0, 17), { animate: true });
    }

    _onPopupRemoved(record) {
        if (this._popupLayer && this._popupMoveHandler) this._popupLayer.off('move', this._popupMoveHandler);
        this._popupMoveHandler = null;
        this._popup = null;
        this._popupLayer = null;
        if (this.popupRecord === record) {
            this.popupRecord = null;
            this.popupType = null;
        }
        if (this.followVehicle === record) this._stopFollowing();
    }

    _closeCardPopup() {
        const popup = this._popup;
        if (popup) {
            if (this.map && typeof this.map.closePopup === 'function') this.map.closePopup(popup);
            else popup.remove?.();
        }
    }

    _stopFollowing() {
        if (this._followLayer && this._followHandler) this._followLayer.off('move', this._followHandler);
        if (this.map && this._followDragHandler) this.map.off('dragstart', this._followDragHandler);
        this._followHandler = null;
        this._followDragHandler = null;
        this._followLayer = null;
        this.followVehicle = null;
    }

    @action onPlaceAdded(place, { target: layer }) {
        this.#setResourceLayer(place, layer);
    }

    /** A place marker click opens the place card popup; its "View details" opens the place panel. */
    @action onPlaceClicked(place, event) {
        return this._openCardPopup('place', place, event);
    }

    /** The details panel the last marker click opened, replaced by the next click. */
    mapPanelId = null;

    /**
     * Open a marker's details panel in place of the one the previous marker click opened.
     * Each click used to stack another panel, so clicking a few markers left as many panels to
     * close one by one.
     */
    @action async openMapPanel(actions, resource, viewOptions = {}) {
        const previous = this.mapPanelId;
        this.mapPanelId = null;
        if (previous) {
            await this.resourceContextPanel.close(previous);
        }

        const id = await actions.panel.view(resource, {
            ...viewOptions,
            size: 'xs',
            onOpen: () => {
                this.mapManager.once?.('moveend', () => this.mapManager.panBy?.(200, 0)) ?? this.map?.once?.('moveend', () => this.map?.panBy?.([200, 0]));
            },
        });
        this.mapPanelId = id ?? null;

        return id;
    }

    @action onServiceAreaLayerAdded(serviceArea, { target: layer }) {
        this.#setResourceLayer(serviceArea, layer, { hidden: true });
        this.#createServiceAreaContextMenu(serviceArea, layer);
    }

    @action onZoneLayerAdd(zone, { target: layer }) {
        this.#setResourceLayer(zone, layer, { hidden: true });
        this.#createZoneContextMenu(zone, layer);
    }

    @action rebuildMapContextMenu() {
        if (!this.map) {
            return;
        }

        this.#createMapContextMenu(this.map);
        this.#refreshResourceContextMenus();
        this.#pruneResourceContextMenus();
    }

    @action syncServiceAreaContextMenus() {
        this.rebuildMapContextMenu();
    }

    /**
     * "Fit to fleet" (map toolbar): frame every vehicle with a position that the map has loaded, clear of the
     * on-map controls. Falls back to the drivers when no vehicle has a position; does nothing without either.
     *
     * @return {Boolean} whether the view was fitted
     */
    @action fitToFleet() {
        if (!this.map) return false;
        const bounds = positionedBounds(this.vehicles) ?? positionedBounds(this.drivers);
        if (!bounds) return false;

        const options = { maxZoom: FIT_VEHICLES_MAX_ZOOM, padding: [40, 40], animate: true };
        if (typeof this.mapManager.fitBounds === 'function' && this.mapManager.adapter) {
            this.mapManager.fitBounds(bounds, options);
        } else {
            this.map.fitBounds?.(bounds, clearOfControls(this.map, options));
        }

        return true;
    }

    /**
     * When the company chose "Fit to my vehicles", frame every positioned
     * vehicle before the first viewport-filtered load. With no positioned
     * vehicles the map stays on the default view resolved by the location
     * service.
     *
     * @return {Boolean} whether the view was fitted
     */
    @task *fitToPositionedVehicles() {
        if (!this.mapSettings.fitMapToVehicles || this.abilities.cannot('fleet-ops list vehicle')) {
            return false;
        }

        try {
            const params = { limit: this.liveViewportResourceLimit };
            const vehicles = yield this.liveMapPrefetch.take('fleet-ops/live/vehicles', params) ?? this.fetch.get('fleet-ops/live/vehicles', params);
            const bounds = positionedBounds(vehicles);
            if (!bounds) {
                return false;
            }

            const options = { maxZoom: FIT_VEHICLES_MAX_ZOOM, padding: [40, 40], animate: false };
            if (typeof this.mapManager.fitBounds === 'function' && this.mapManager.adapter) {
                this.mapManager.fitBounds(bounds, options);
            } else {
                this.map?.fitBounds?.(bounds, clearOfControls(this.map, options));
            }

            return true;
        } catch (err) {
            debug('Failed to fit live map to vehicles: ' + err.message);
            return false;
        }
    }

    /** load resources and wait for stuff here and trigger map ready **/
    @task *load() {
        try {
            yield this.fitToPositionedVehicles.perform();

            // Get initial map bounds for spatial filtering (provider-agnostic)
            const mapBounds = this.mapManager.getBounds?.() ?? (this.map ? this.map.getBounds() : null);
            const bounds = this.#serializeBoundsForRequest(mapBounds);
            const params = this.#liveViewportRequestParams(bounds);

            const data = yield all([
                this.loadResource.perform('routes'),
                this.loadResource.perform('vehicles', { params }),
                this.loadResource.perform('drivers', { params }),
                this.loadResource.perform('places', { params }),
                this.loadResource.perform('service-areas'),
            ]);

            this.#createMapContextMenu(this.map);
            this.trigger('onLoaded', { map: this.map, data });
            this.ready = true;
        } catch (err) {
            debug('Failed to load live map: ' + err.message);
        }
    }

    @task({ restartable: true }) *reloadResourcesInViewport() {
        if (!this.map && !this.mapManager.isReady) {
            return;
        }
        if (this.isViewportReloadSuspended) {
            return;
        }

        yield timeout(this.liveViewportReloadDebounceMs);

        if (this.isViewportReloadSuspended) {
            return;
        }

        // Get current map bounds (provider-agnostic)
        const rawBounds = this.mapManager.getBounds?.() ?? this.map?.getBounds();
        if (!rawBounds) return;
        const bounds = this.#serializeBoundsForRequest(rawBounds);
        if (!bounds) return;
        const params = this.#liveViewportRequestParams(bounds);

        // Reload spatially-filtered resources (drivers, vehicles, places)
        // Orders, routes, and service-areas are not spatially filtered
        try {
            yield all([this.loadResource.perform('vehicles', { params }), this.loadResource.perform('drivers', { params }), this.loadResource.perform('places', { params })]);
        } catch (err) {
            debug('Failed to reload resources in viewport: ' + err.message);
        }
    }

    @task *loadResource(path, options = {}) {
        // Permissions use the singular resource name (e.g. `fleet-ops list vehicle`), not the plural endpoint path.
        if (this.abilities.cannot(`fleet-ops list ${singularize(path)}`)) return [];

        if (path === 'service-areas') {
            const serviceAreas = yield this.serviceAreaActions.loadAll.perform();
            this.trigger('onServiceAreasLoaded', serviceAreas);
            return serviceAreas;
        }

        const name = camelize(path);
        const callback = `on${capitalize(name)}Loaded`;
        const params = options.params ?? {};
        const url = `fleet-ops/live/${path}`;

        try {
            const fetchOptions = { normalizeToEmberData: true, normalizeModelType: singularize(dasherize(name)) };
            const data = yield this.liveMapPrefetch.take(url, params, fetchOptions) ?? this.fetch.get(url, params, fetchOptions);

            this.trigger(callback, data);
            this[name] = data;

            if (typeof options.onLoaded === 'function') {
                options.onLoaded(data);
            }

            return data;
        } catch (err) {
            debug('Failed to load resource: ' + err.message);
            if (typeof options.onFailure === 'function') {
                options.onFailure(err);
            }
        }
    }

    isReady() {
        return this.ready === true;
    }

    get shouldUseGoogleMaps() {
        return this.mapSettings.isGoogleMaps;
    }

    async prepareLeafletPlugins() {
        try {
            await ensureLeafletPluginsReady();
            if (!this.isDestroying && !this.isDestroyed) {
                this.leafletPluginsReady = true;
            }
        } catch (error) {
            debug('Failed to prepare Leaflet plugins: ' + error.message);
        }
    }

    /**
     * Get valid zoom level for map initialization
     * @returns {number} Valid zoom level between 1-20
     */
    getValidZoom() {
        const zoom = this.args.zoom;
        // Validate zoom is a valid number within Leaflet bounds (1-20)
        if (typeof zoom === 'number' && !isNaN(zoom) && zoom >= 1 && zoom <= 20) {
            return zoom;
        }
        // The company's default view (or a country centre) suggests its own zoom
        const locationZoom = this.location.getZoom?.();
        if (isZoom(locationZoom)) {
            return locationZoom;
        }
        // Return default zoom of 14 if invalid
        return 14;
    }

    /**
     * Handles a geofence.entered event from the GeofenceEventBus.
     * Briefly highlights the geofence layer on the map to provide visual feedback.
     *
     * @param {Object} event - Normalised geofence event object
     */
    #handleGeofenceEntered(event) {
        debug(`[LiveMap] geofence.entered — driver: ${event.driverName}, geofence: ${event.geofenceName}`);
        this.#flashGeofenceLayer(event.geofenceUuid, '#22c55e'); // green
    }

    /**
     * Handles a geofence.exited event from the GeofenceEventBus.
     * Briefly highlights the geofence layer on the map to provide visual feedback.
     *
     * @param {Object} event - Normalised geofence event object
     */
    #handleGeofenceExited(event) {
        debug(`[LiveMap] geofence.exited — driver: ${event.driverName}, geofence: ${event.geofenceName}`);
        this.#flashGeofenceLayer(event.geofenceUuid, '#ef4444'); // red
    }

    /**
     * Briefly changes the fill colour of a geofence polygon layer on the map
     * to provide visual feedback when a driver enters or exits.
     *
     * @param {string} geofenceUuid - UUID of the zone or service area
     * @param {string} flashColor   - Hex colour to flash
     */
    #flashGeofenceLayer(geofenceUuid, flashColor) {
        if (!geofenceUuid || !this.map) {
            return;
        }

        // Iterate over all Leaflet layers to find the matching geofence polygon
        this.map.eachLayer((layer) => {
            const model = layer._model;
            if (model && model.uuid === geofenceUuid && typeof layer.setStyle === 'function') {
                const originalStyle = {
                    color: layer.options.color,
                    fillColor: layer.options.fillColor,
                    weight: layer.options.weight,
                };

                // Flash to the event colour
                layer.setStyle({ color: flashColor, fillColor: flashColor, weight: 3 });

                // Restore original style after 2 seconds
                setTimeout(() => {
                    if (!layer._map) return; // layer may have been removed
                    layer.setStyle(originalStyle);
                }, 2000);
            }
        });
    }

    /**
     * Handles location updates from the location service
     * @param {Object} coordinates - The new coordinates
     */
    #handleLocationUpdate(coordinates) {
        if (coordinates && typeof coordinates.latitude === 'number' && typeof coordinates.longitude === 'number') {
            this.latitude = coordinates.latitude;
            this.longitude = coordinates.longitude;
            if (isZoom(coordinates.zoom) && !isZoom(this.args.zoom)) {
                this.zoom = coordinates.zoom;
            }

            // Update map position if map is loaded
            if (this.map && this.map.setView) {
                this.map.setView([coordinates.latitude, coordinates.longitude], this.zoom);
            }
        }
    }

    /**
     * Updates coordinates from location service on initialization
     */
    #updateCoordinatesFromLocation() {
        // Initial coordinates are already set via tracked properties
        // This method ensures we have the latest location service values
        this.latitude = this.location.getLatitude();
        this.longitude = this.location.getLongitude();
    }

    #setMap(map) {
        // A new map from the same component: forget the previous map's layers first.
        if (this.map && this.map !== map && this.leafletMapManager.map === this.map) {
            this.leafletLayerVisibilityManager.reset();
        }
        set(map, 'livemap', this);
        this.map = map;
        this.markers?.destroy();
        this.markers = new LiveMapMarkers({ map, trigger: this.trigger });
        this.markersReady = true;
        this.syncMarkers();
        this.leafletMapManager.setMap(map);
        this.mapManager.setLivemap(this);
        // Also register with the provider-agnostic manager so all services can use it
        this.mapManager.setActiveProvider('leaflet');
        this.mapManager.setMapInstance(map);
        this.universe.trigger('fleet-ops.live-map.loaded', map);
        this.universe.set('component:fleet-ops:live-map', this);
    }

    /**
     * Called when the Google Maps adapter initialises.
     * Registers the adapter as the active provider so all services
     * route through the provider-agnostic MapManagerService.
     *
     * @param {import('../services/map-manager').default} adapter
     */
    #setMapFromAdapter(map) {
        this.map = map;
        this.mapManager.setLivemap(this);
        this.mapManager.setActiveProvider('google');
        this.universe.trigger('fleet-ops.live-map.loaded', map);
        this.universe.set('component:fleet-ops:live-map', this);
    }

    #serializeBoundsForRequest(rawBounds) {
        if (!rawBounds) return null;

        if (isArray(rawBounds) && rawBounds.length === 2) {
            const [[south, west], [north, east]] = rawBounds;
            return [south, west, north, east].every(Number.isFinite) ? [south, west, north, east] : null;
        }

        if (typeof rawBounds.getSouth === 'function') {
            const bounds = [rawBounds.getSouth(), rawBounds.getWest(), rawBounds.getNorth(), rawBounds.getEast()];
            return bounds.every(Number.isFinite) ? bounds : null;
        }

        if (typeof rawBounds.getSouthWest === 'function') {
            const sw = rawBounds.getSouthWest();
            const ne = rawBounds.getNorthEast();
            const bounds = [sw.lat(), sw.lng(), ne.lat(), ne.lng()];
            return bounds.every(Number.isFinite) ? bounds : null;
        }

        return null;
    }

    #liveViewportRequestParams(bounds) {
        return bounds ? { bounds, limit: this.liveViewportResourceLimit } : { limit: this.liveViewportResourceLimit };
    }

    #setResourceLayer(model, layer, options = {}) {
        const { hidden = false } = options;
        const type = getModelName(model);
        // Leaflet backward-compat: keep leafletLayer for existing code
        set(model, 'leafletLayer', layer);
        this._registeredLayers.add(layer);
        this._layerModels.set(model, layer);
        set(layer, 'record_id', model.id);
        set(layer, 'record_type', type);
        this.leafletLayerVisibilityManager.registerLayer(pluralize(type), layer, { id: model.id, hidden });

        if (type === 'service-area' || type === 'zone') {
            this.mapManager.registerPolygon?.(model.id, layer, { type, hidden });
        } else {
            this.mapManager.registerMarker?.(model.id, layer, { type, hidden });
        }
    }

    #createMapContextMenu(map) {
        const serviceAreas = Array.from(this.serviceAreaActions.serviceAreas ?? []);
        const items = [
            {
                text: this.intl.t('live-map.show-coordinates'),
                callback: this.mapManager.showCoordinates?.bind(this.mapManager) ?? this.leafletMapManager.showCoordinates,
                index: 0,
            },
            {
                text: this.intl.t('live-map.center-map'),
                callback: this.mapManager.centerMap?.bind(this.mapManager) ?? this.leafletMapManager.centerMap,
                index: 1,
            },
            {
                text: this.intl.t('live-map.zoom-in'),
                callback: this.mapManager.zoomIn?.bind(this.mapManager) ?? this.leafletMapManager.zoomIn,
                index: 2,
            },
            {
                text: this.intl.t('live-map.zoom-out'),
                callback: this.mapManager.zoomOut?.bind(this.mapManager) ?? this.leafletMapManager.zoomOut,
                index: 3,
            },
            {
                text: this.intl.t('live-map.toggle-draw-controls'),
                callback: this.geofence.toggleDrawControl.bind(this.geofence),
                index: 4,
            },
            { separator: true },
            {
                text: this.intl.t('live-map.create-new-service'),
                callback: () => this.geofence.createServiceArea(),
                index: 5,
            },
            serviceAreas.length ? { separator: true } : null,
            ...serviceAreas.map((serviceArea, i) => {
                return {
                    text: this.intl.t('live-map.focus-service', { serviceName: this.#resourceDisplayName(serviceArea) }),
                    callback: () => this.geofence.focusServiceArea(serviceArea),
                    index: 6 + i,
                };
            }),
        ].filter(Boolean);

        const registry = this.leafletContextmenuManager.createContextMenu('map', map, items);
        this.universe.trigger('fleet-ops:contextmenu:map:created', registry, this.leafletContextmenuManager);

        return registry;
    }

    #createZoneContextMenu(zone, layer) {
        const zoneName = this.#resourceDisplayName(zone);
        let items = [
            {
                separator: true,
            },
            {
                text: this.intl.t('live-map.edit-zone', { zoneName }),
                callback: () => this.zoneActions.modal.edit(zone),
            },
            {
                text: this.intl.t('live-map.delete-zone', { zoneName }),
                callback: () => this.#deleteZone(zone),
            },
        ];

        if (!this.mapManager.isGoogleMaps) {
            items.splice(2, 0, {
                text: this.intl.t('live-map.edit-boundaries', { resource: zoneName }),
                callback: () => this.geofence.editZone(zone),
            });
        }

        // create contextmenu registry
        const contextmenuRegistry = this.leafletContextmenuManager.createContextMenu(this.#resourceContextKey('zone', zone), layer, items, { zone });
        this.universe.trigger('fleet-ops:contextmenu:zone:created', contextmenuRegistry, this.leafletContextmenuManager);

        return contextmenuRegistry;
    }

    #createServiceAreaContextMenu(serviceArea, layer) {
        const serviceName = this.#resourceDisplayName(serviceArea);
        let items = [
            {
                separator: true,
            },
            {
                text: this.intl.t('live-map.blur-service', { serviceName }),
                callback: () => this.geofence.blurServiceArea(serviceArea),
            },
            {
                text: this.intl.t('live-map.create-zone', { serviceName }),
                callback: () => this.geofence.createZone(serviceArea),
            },
            {
                text: this.intl.t('live-map.edit-service', { serviceName }),
                callback: () => this.serviceAreaActions.modal.edit(serviceArea),
            },
            {
                text: this.intl.t('live-map.delete-service', { serviceName }),
                callback: () => this.#deleteServiceArea(serviceArea),
            },
        ];

        if (!this.mapManager.isGoogleMaps) {
            items.splice(4, 0, {
                text: this.intl.t('live-map.edit-boundaries', { resource: serviceName }),
                callback: () => this.geofence.editServiceArea(serviceArea),
            });
        }

        // create contextmenu registry
        const contextmenuRegistry = this.leafletContextmenuManager.createContextMenu(this.#resourceContextKey('service-area', serviceArea), layer, items, { serviceArea });
        this.universe.trigger('fleet-ops:contextmenu:service-area:created', contextmenuRegistry, this.leafletContextmenuManager);

        return contextmenuRegistry;
    }

    #resourceContextKey(type, resource) {
        return `${type}:${resource?.public_id ?? resource?.id}`;
    }

    #resourceDisplayName(resource) {
        return resource?.get?.('name') || resource?.name || resource?.display_name || resource?.public_id || resource?.id || '';
    }

    #deleteServiceArea(serviceArea) {
        const zones = Array.from(serviceArea?.zones ?? []);

        return this.serviceAreaActions.delete(
            serviceArea,
            {},
            {
                callback: () => {
                    this.#removeServiceAreaFromMapState(serviceArea, zones);
                    this.rebuildMapContextMenu();
                },
            }
        );
    }

    #deleteZone(zone) {
        return this.zoneActions.delete(
            zone,
            {},
            {
                callback: () => {
                    this.#removeZoneFromMapState(zone);
                    this.rebuildMapContextMenu();
                },
            }
        );
    }

    #removeServiceAreaFromMapState(serviceArea, zones = []) {
        const serviceAreaId = serviceArea?.id;
        const serviceAreaKey = this.#resourceContextKey('service-area', serviceArea);

        zones.forEach((zone) => this.#removeZoneFromMapState(zone));
        this.#removeOverlay(serviceArea);
        this.leafletContextmenuManager.removeContextMenu(serviceAreaKey);

        this.serviceAreaActions.serviceAreas = Array.from(this.serviceAreaActions.serviceAreas ?? []).filter((candidate) => candidate?.id !== serviceAreaId);
    }

    #removeZoneFromMapState(zone) {
        const zoneId = zone?.id;
        const zoneKey = this.#resourceContextKey('zone', zone);

        this.#removeOverlay(zone);
        this.leafletContextmenuManager.removeContextMenu(zoneKey);

        for (const serviceArea of Array.from(this.serviceAreaActions.serviceAreas ?? [])) {
            const zones = serviceArea?.zones;
            if (!zones) {
                continue;
            }

            const currentZones = Array.from(zones);
            const nextZones = currentZones.filter((candidate) => candidate?.id !== zoneId);
            if (nextZones.length !== currentZones.length) {
                if (typeof zones.removeObject === 'function') {
                    zones.removeObject(zone);
                } else {
                    serviceArea.set?.('zones', nextZones);
                }
                break;
            }
        }

        this.serviceAreaActions.serviceAreas = Array.from(this.serviceAreaActions.serviceAreas ?? []);
    }

    #removeOverlay(resource) {
        if (!resource?.id) {
            return;
        }

        this.mapManager.removeOverlay?.(resource.id);

        const layer = resource?.leafletLayer;
        if (layer) {
            this.mapManager.removeLayer?.(layer);
        }
    }

    #refreshResourceContextMenus() {
        for (const serviceArea of Array.from(this.serviceAreaActions.serviceAreas ?? [])) {
            const serviceAreaLayer = this.mapManager.getOverlay(serviceArea?.id) ?? serviceArea?.leafletLayer;
            if (serviceAreaLayer) {
                this.#createServiceAreaContextMenu(serviceArea, serviceAreaLayer);
            }

            for (const zone of Array.from(serviceArea?.zones ?? [])) {
                const zoneLayer = this.mapManager.getOverlay(zone?.id) ?? zone?.leafletLayer;
                if (zoneLayer) {
                    this.#createZoneContextMenu(zone, zoneLayer);
                }
            }
        }
    }

    #pruneResourceContextMenus() {
        const activeServiceAreaKeys = new Set();
        const activeZoneKeys = new Set();

        for (const serviceArea of Array.from(this.serviceAreaActions.serviceAreas ?? [])) {
            activeServiceAreaKeys.add(this.#resourceContextKey('service-area', serviceArea));

            for (const zone of Array.from(serviceArea?.zones ?? [])) {
                activeZoneKeys.add(this.#resourceContextKey('zone', zone));
            }
        }

        for (const registry of Object.values(this.leafletContextmenuManager.contextMenuRegistry ?? {})) {
            if (registry?.serviceArea && !activeServiceAreaKeys.has(this.#resourceContextKey('service-area', registry.serviceArea))) {
                this.leafletContextmenuManager.removeContextMenu(this.#resourceContextKey('service-area', registry.serviceArea));
            }

            if (registry?.zone && !activeZoneKeys.has(this.#resourceContextKey('zone', registry.zone))) {
                this.leafletContextmenuManager.removeContextMenu(this.#resourceContextKey('zone', registry.zone));
            }
        }
    }

    #createDriverContextMenu(driver, layer) {
        let items = [
            {
                separator: true,
            },
            {
                text: this.intl.t('live-map.view-driver', { driverName: driver.name }),
                callback: () => this.driverActions.panel.view(driver),
            },
            {
                text: this.intl.t('live-map.edit-driver', { driverName: driver.name }),
                callback: () => this.driverActions.panel.edit(driver, { useDefaultSaveTask: true }),
            },
            {
                text: this.intl.t('live-map.delete-driver', { driverName: driver.name }),
                callback: () => this.driverActions.delete(driver),
            },
            {
                text: this.intl.t('live-map.view-vehicle-for', { driverName: driver.name }),
                callback: () => this.vehicleActions.panel.view(driver.vehicle),
            },
        ];

        // append items from universe registry
        const registeredContextMenuItems = this.menuService.getMenuItems('fleet-ops:contextmenu:driver');
        if (isArray(registeredContextMenuItems)) {
            items = [
                ...items,
                ...registeredContextMenuItems.map((menuItem) => {
                    return {
                        text: menuItem.title,
                        callback: () => {
                            const callbackContext = {
                                driver,
                                layer,
                                contextmenuService: this.leafletContextmenuManager,
                                menuItem,
                            };
                            return menuItem.onClick(callbackContext);
                        },
                    };
                }),
            ];
        }

        // create contextmenu registry
        const contextmenuRegistry = this.leafletContextmenuManager.createContextMenu(`driver:${driver.public_id}`, layer, items, { driver });
        this.universe.trigger('fleet-ops:contextmenu:driver:created', contextmenuRegistry, this.leafletContextmenuManager);

        return contextmenuRegistry;
    }

    #createVehicleContextMenu(vehicle, layer) {
        let items = [
            {
                separator: true,
            },
            {
                text: this.intl.t('live-map.view-vehicle', { vehicleName: vehicle.displayName }),
                callback: () => this.vehicleActions.panel.view(vehicle),
            },
            {
                text: this.intl.t('live-map.edit-vehicle', { vehicleName: vehicle.displayName }),
                callback: () => this.vehicleActions.panel.edit(vehicle, { useDefaultSaveTask: true }),
            },
            {
                text: this.intl.t('live-map.delete-vehicle', { vehicleName: vehicle.displayName }),
                callback: () => this.vehicleActions.delete(vehicle),
            },
        ];

        // append items from universe registry
        const registeredContextMenuItems = this.menuService.getMenuItems('fleet-ops:contextmenu:vehicle');
        if (isArray(registeredContextMenuItems)) {
            items = [
                ...items,
                ...registeredContextMenuItems.map((menuItem) => {
                    return {
                        text: menuItem.title,
                        callback: () => {
                            const callbackContext = {
                                vehicle,
                                layer,
                                contextmenuService: this.leafletContextmenuManager,
                                menuItem,
                            };
                            return menuItem.onClick(callbackContext);
                        },
                    };
                }),
            ];
        }

        // create contextmenu registry
        const contextmenuRegistry = this.leafletContextmenuManager.createContextMenu(`vehicle:${vehicle.public_id}`, layer, items, { vehicle });
        this.universe.trigger('fleet-ops:contextmenu:vehicle:created', contextmenuRegistry, this.leafletContextmenuManager);

        return contextmenuRegistry;
    }
}
