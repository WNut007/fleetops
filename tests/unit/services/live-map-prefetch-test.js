import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';

function stub(owner, name, props) {
    owner.unregister(`service:${name}`);
    owner.register(
        `service:${name}`,
        class extends Service {
            constructor() {
                super(...arguments);
                Object.assign(this, props);
            }
        }
    );
}

module('Unit | Service | live-map-prefetch', function (hooks) {
    setupTest(hooks);

    let calls;
    hooks.beforeEach(function () {
        calls = [];
        stub(this.owner, 'fetch', { get: (url, params = {}, options = {}) => (calls.push([url, params, options]), Promise.resolve({ url })) });
        stub(this.owner, 'abilities', { can: () => true, cannot: () => false });
        stub(this.owner, 'map-settings', { fitMapToVehicles: true });
        stub(this.owner, 'order-list-overlay', { prefetch: () => calls.push(['overlay.prefetch']) });
    });

    test('start requests what the live map page needs that does not depend on the rendered map', function (assert) {
        this.owner.lookup('service:live-map-prefetch').start();

        assert.deepEqual(
            calls.map(([url]) => url),
            ['fleet-ops/live/operations-monitor', 'fleet-ops/metrics', 'fleet-ops/live/routes', 'fleet-ops/live/vehicles', 'overlay.prefetch']
        );
        assert.deepEqual(calls[3][1], { limit: 500 }, 'vehicles to fit the map: no bounds, same limit as the live map');
    });

    test('without the fit-to-vehicles setting or the permission nothing extra is fetched', function (assert) {
        stub(this.owner, 'map-settings', { fitMapToVehicles: false });
        stub(this.owner, 'abilities', { can: (ability) => ability !== 'fleet-ops list route', cannot: () => false });
        this.owner.lookup('service:live-map-prefetch').start();

        assert.deepEqual(
            calls.map(([url]) => url),
            ['fleet-ops/live/operations-monitor', 'fleet-ops/metrics', 'overlay.prefetch']
        );
    });

    test('take hands out a prefetched response once, only for the same arguments', async function (assert) {
        const prefetch = this.owner.lookup('service:live-map-prefetch');
        const promise = prefetch.get('fleet-ops/metrics', { discover: ['active_live_orders'] });

        assert.strictEqual(prefetch.take('fleet-ops/metrics', { discover: ['other'] }), null, 'other params: not prefetched');
        assert.strictEqual(prefetch.take('fleet-ops/metrics', { discover: ['active_live_orders'] }), promise);
        assert.strictEqual(prefetch.take('fleet-ops/metrics', { discover: ['active_live_orders'] }), null, 'used once');
        assert.deepEqual(await promise, { url: 'fleet-ops/metrics' });
    });

    test('a failed prefetch is handed to its consumer, which handles the error', async function (assert) {
        stub(this.owner, 'fetch', { get: () => Promise.reject(new Error('offline')) });
        const prefetch = this.owner.lookup('service:live-map-prefetch');
        prefetch.get('fleet-ops/metrics');

        await assert.rejects(prefetch.take('fleet-ops/metrics'), /offline/);
    });
});
