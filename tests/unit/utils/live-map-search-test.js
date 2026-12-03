import { module, test } from 'qunit';
import highlightParts from '@fleetbase/fleetops-engine/utils/highlight-parts';
import buildSearchRouteLayer, { searchOrderRoutePoints } from '@fleetbase/fleetops-engine/utils/search-route-layer';
import { isSearchShortcut, countVehicleStates } from '@fleetbase/fleetops-engine/components/map/search';

module('Unit | Utility | live map search', function () {
    test('highlightParts marks every word, case-insensitive, Thai too', function (assert) {
        assert.deepEqual(highlightParts('DSV9363500500TH', 'dsv'), [
            { text: 'DSV', hit: true },
            { text: '9363500500TH', hit: false },
        ]);
        assert.deepEqual(highlightParts('สมชาย ศักดิ์สิทธิ์', 'ศักดิ์'), [
            { text: 'สมชาย ', hit: false },
            { text: 'ศักดิ์', hit: true },
            { text: 'สิทธิ์', hit: false },
        ]);
        assert.deepEqual(
            highlightParts('a.b', '.'),
            [
                { text: 'a', hit: false },
                { text: '.', hit: true },
                { text: 'b', hit: false },
            ],
            'regex characters are literal'
        );
        assert.deepEqual(highlightParts('Plate', ''), [{ text: 'Plate', hit: false }]);
        assert.deepEqual(highlightParts(null, 'x'), []);
    });

    test('"/" is the shortcut only outside text fields and without modifiers', function (assert) {
        const div = document.createElement('div');
        assert.true(isSearchShortcut({ key: '/', target: div }));
        assert.false(isSearchShortcut({ key: '/', target: document.createElement('input') }));
        assert.false(isSearchShortcut({ key: '/', target: document.createElement('textarea') }));
        assert.false(isSearchShortcut({ key: '/', ctrlKey: true, target: div }));
        assert.false(isSearchShortcut({ key: 'a', target: div }));
    });

    test('countVehicleStates uses the map card rule (online + 5 km/h)', function (assert) {
        assert.deepEqual(countVehicleStates([{ online: true, speed: 5 }, { online: true, speed: '4.9' }, { online: false, speed: 60 }, {}]), {
            all: 4,
            moving: 1,
            parked: 1,
            offline: 2,
        });
        assert.deepEqual(countVehicleStates(), { all: 0, moving: 0, parked: 0, offline: 0 });
    });

    test('an order from the search becomes its stops in order, without the ones lacking a position', function (assert) {
        const order = {
            tracking: 'DSV1TH',
            status: 'dispatched',
            vehicle: { location: [13.6, 100.7] },
            stops: [
                { role: 'pickup', name: 'A', location: [13.9, 100.5] },
                { role: 'waypoint', number: 1, name: 'B' },
                { role: 'dropoff', name: 'C', location: [14.0, 100.6] },
            ],
        };
        const points = searchOrderRoutePoints(order);
        assert.deepEqual(
            points.map((p) => [p.role, p.latLng]),
            [
                ['pickup', [13.9, 100.5]],
                ['dropoff', [14.0, 100.6]],
            ]
        );

        const added = [];
        const layer = () => ({ addTo: (group) => (added.push(group), layer()), bindTooltip: () => layer() });
        const L = {
            layerGroup: () => ({ id: 'group' }),
            polyline: (latLngs, options) => (added.push(['line', latLngs.length, options.dashArray]), layer()),
            marker: (latLng, options) => (added.push(['marker', options.alt]), layer()),
            divIcon: (options) => options,
        };
        const built = buildSearchRouteLayer(L, order);
        assert.deepEqual(
            built.bounds,
            [
                [13.9, 100.5],
                [14.0, 100.6],
                [13.6, 100.7],
            ],
            'stops and the vehicle are framed'
        );
        assert.deepEqual(added.filter(Array.isArray), [
            ['line', 2, '8 8'],
            ['marker', 'Pickup'],
            ['marker', 'Dropoff'],
        ]);
        assert.strictEqual(buildSearchRouteLayer(L, { stops: [] }), null);
    });
});
