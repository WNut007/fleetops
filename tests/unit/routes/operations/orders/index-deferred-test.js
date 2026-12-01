import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';
import config from 'ember-get-config';
import OrdersIndexRoute from '@fleetbase/fleetops-engine/routes/operations/orders/index';

module('Unit | Route | operations/orders/index | map layout', function (hooks) {
    setupTest(hooks);

    let queries, prefetches;
    hooks.beforeEach(function () {
        // ember-core reads config.API.host when its modules load; the dummy app has no API block.
        config.API = config.API ?? { host: 'http://localhost', namespace: 'int/v1' };
        queries = [];
        prefetches = 0;
        this.owner.unregister('service:store');
        this.owner.register(
            'service:store',
            class extends Service {
                query(type, params) {
                    queries.push([type, params]);
                    return Promise.resolve([]);
                }
            }
        );
        this.owner.register(
            'service:live-map-prefetch',
            class extends Service {
                start() {
                    prefetches++;
                }
            }
        );
        // Engine routes are not resolvable from the dummy app by name; register the class directly.
        this.owner.register('route:operations/orders/index', OrdersIndexRoute);
    });

    test('the map layout starts the live map requests and does not wait for the orders page', function (assert) {
        const route = this.owner.lookup('route:operations/orders/index');

        assert.deepEqual(route.model({ page: 1 }), { deferredOrderQuery: { page: 1 } }, 'no layout = map');
        assert.deepEqual(route.model({ page: 2, layout: 'map' }), { deferredOrderQuery: { page: 2, layout: 'map' } });
        assert.strictEqual(queries.length, 0);
        assert.strictEqual(prefetches, 2);
    });

    test('the table and board layouts load the orders page as before', async function (assert) {
        const route = this.owner.lookup('route:operations/orders/index');

        await route.model({ page: 1, layout: 'table' });
        await route.model({ page: 1, layout: 'kanban' });

        assert.deepEqual(queries, [
            ['order', { page: 1, layout: 'table' }],
            ['order', { page: 1, layout: 'kanban' }],
        ]);
        assert.strictEqual(prefetches, 0);
    });
});
