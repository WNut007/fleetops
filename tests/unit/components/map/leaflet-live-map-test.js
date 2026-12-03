import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import LeafletLiveMapComponent from '@fleetbase/fleetops-engine/components/map/leaflet-live-map';

module('Unit | Component | map/leaflet-live-map', function (hooks) {
    setupTest(hooks);

    function makeMap() {
        const closed = [];
        let next = 0;
        const map = Object.create(LeafletLiveMapComponent.prototype);
        map.mapPanelId = null;
        Object.defineProperty(map, 'resourceContextPanel', { value: { close: async (id) => closed.push(id) } });
        Object.defineProperty(map, 'mapManager', { value: {} });
        const actions = { opened: [], panel: { view: async (resource, options) => (actions.opened.push([resource, options.size]), `panel-${++next}`) } };

        return { map, closed, actions };
    }

    test('a marker click replaces the panel the previous marker click opened', async function (assert) {
        const { map, closed, actions } = makeMap();

        assert.strictEqual(await map.openMapPanel(actions, 'vehicle-1'), 'panel-1');
        assert.deepEqual(closed, [], 'nothing to replace on the first click');

        assert.strictEqual(await map.openMapPanel(actions, 'vehicle-1'), 'panel-2');
        assert.strictEqual(await map.openMapPanel(actions, 'driver-2'), 'panel-3');

        assert.deepEqual(closed, ['panel-1', 'panel-2'], 'each click closes the previous map panel');
        assert.deepEqual(
            actions.opened,
            [
                ['vehicle-1', 'xs'],
                ['vehicle-1', 'xs'],
                ['driver-2', 'xs'],
            ],
            'each click opens the clicked resource'
        );
        assert.strictEqual(map.mapPanelId, 'panel-3');
    });

    test('marker click actions route to the matching resource panel', async function (assert) {
        const { map, actions } = makeMap();
        Object.defineProperty(map, 'driverActions', { value: actions });
        Object.defineProperty(map, 'vehicleActions', { value: actions });
        Object.defineProperty(map, 'placeActions', { value: actions });

        await map.onDriverClicked('d');
        await map.onVehicleClicked('v');
        await map.onPlaceClicked('p');

        assert.deepEqual(
            actions.opened.map(([resource]) => resource),
            ['d', 'v', 'p']
        );
    });

    test('with a Leaflet layer a marker click opens that marker\'s card popup; "View details" then opens its panel', async function (assert) {
        const { map, actions } = makeMap();
        Object.defineProperty(map, 'placeActions', { value: actions });
        Object.defineProperty(map, 'driverActions', { value: actions });
        const opened = [];
        const saved = { L: window.L, leaflet: window.leaflet };
        const popup = (options) => {
            const handlers = {};
            const p = {
                options,
                setLatLng: () => p,
                setContent: () => p,
                on: (name, fn) => ((handlers[name] = fn), p),
                openOn: () => (opened.push(p), p),
                update: () => {},
                remove: () => handlers.remove?.(),
            };
            return p;
        };
        window.leaflet = undefined;
        window.L = { popup };
        try {
            map.map = { closePopup: (p) => p.remove() };
            map.popupElement = document.createElement('div');
            const layer = { getLatLng: () => [13.91, 100.61], on: () => {}, off: () => {}, closeTooltip: () => {} };

            map.onPlaceClicked('place-1', { target: layer });
            assert.strictEqual(map.popupType, 'place');
            assert.strictEqual(map.popupRecord, 'place-1');
            assert.strictEqual(opened.length, 1, 'one popup');
            assert.strictEqual(opened[0].options.className, 'sc-map-card-popup');
            assert.strictEqual(opened[0].options.minWidth, 340);

            map.onDriverClicked('driver-1', { target: layer });
            assert.strictEqual(map.popupType, 'driver', 'the next click replaces the popup');
            assert.strictEqual(map.popupVehicle, null, 'no vehicle popup open');

            await map.openPopupDetails();
            assert.deepEqual(actions.opened, [['driver-1', 'xs']], 'View details opens the driver panel');
            assert.strictEqual(map.popupRecord, null, 'and closes the popup');
        } finally {
            window.L = saved.L;
            window.leaflet = saved.leaflet;
        }
    });

    test('the status filter limits vehicle markers, hides drivers, and closes a popup it hides', function (assert) {
        const { map } = makeMap();
        const moving = { uuid: 'v-1', online: true, speed: 30 };
        const parked = { uuid: 'v-2', online: true, speed: 0 };
        const offline = { uuid: 'v-3', online: false };
        const driver = { uuid: 'd-1' };
        map.vehicles = [moving, parked, offline];
        map.drivers = [driver];
        let closedPopups = 0;
        map._closeCardPopup = () => closedPopups++;

        assert.strictEqual(map.vehicleFilter, 'all');
        assert.deepEqual(map.visibleVehicles, [moving, parked, offline]);
        assert.deepEqual(map.visibleDrivers, [driver]);

        map.popupType = 'vehicle';
        map.popupRecord = parked;
        map.setVehicleFilter('moving');
        assert.deepEqual(map.visibleVehicles, [moving]);
        assert.deepEqual(map.visibleDrivers, [], 'drivers belong to "all" only');
        assert.strictEqual(closedPopups, 1, 'the parked vehicle popup closes');

        map.popupRecord = moving;
        map.setVehicleFilter('offline');
        assert.deepEqual(map.visibleVehicles, [offline]);
        map.setVehicleFilter('bogus');
        assert.strictEqual(map.vehicleFilter, 'all', 'unknown filters fall back to all');
    });
});
