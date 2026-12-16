import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';
import config from 'ember-get-config';
import OrdersIndexController from '@fleetbase/fleetops-engine/controllers/operations/orders/index';

module('Unit | Controller | operations/orders/index | keep-alive', function (hooks) {
    setupTest(hooks);

    hooks.beforeEach(function () {
        // ember-core's fetch service / application adapter read config.API.host when they load; the dummy app has no API block.
        config.API = config.API ?? { host: 'http://localhost', namespace: 'int/v1' };
        // The controller starts the company socket subscription in its constructor.
        this.owner.register(
            'service:order-socket-events',
            class extends Service {
                startCompany() {}
            }
        );
        // Engine controllers are not resolvable from the dummy app by name; register the class directly.
        this.owner.register('controller:operations/orders/index', OrdersIndexController);
    });

    test('switching keeps the layout being left and the one shown mounted, and keeps the table reference', function (assert) {
        const controller = this.owner.lookup('controller:operations/orders/index');
        const table = { id: 'table' };
        controller.table = table;

        controller.changeLayout('table');
        assert.deepEqual(controller.mountedLayouts, { map: true, table: true, kanban: false });
        controller.changeLayout('map');
        controller.changeLayout('kanban');

        assert.strictEqual(controller.layout, 'kanban');
        assert.deepEqual(controller.mountedLayouts, { map: true, table: true, kanban: true });
        assert.strictEqual(controller.table, table, 'the mounted table stays usable');
    });

    test('an order opened beside the table draws its route once, when the map is shown', function (assert) {
        const controller = this.owner.lookup('controller:operations/orders/index');
        let drawn = 0;
        controller.changeLayout('table');
        controller.onMapShown = () => drawn++;

        controller.changeLayout('kanban');
        assert.strictEqual(drawn, 0);
        controller.changeLayout('map');
        controller.changeLayout('table');
        controller.changeLayout('map');
        assert.strictEqual(drawn, 1);
    });

    test('leaving the route drops the table reference and the mounted layouts', function (assert) {
        const controller = this.owner.lookup('controller:operations/orders/index');
        controller.table = { id: 'table' };
        controller.changeLayout('table');

        controller.resetKeepAlive();

        assert.strictEqual(controller.table, null);
        assert.deepEqual(controller.mountedLayouts, { map: false, table: false, kanban: false });
        assert.strictEqual(controller.prerenderRows, null);
    });

    test('map layout: the orders page is loaded when the table is shown, once, and feeds the table', async function (assert) {
        const page = Object.assign([{ id: 'o1' }], { meta: { total: 1 } });
        const queries = [];
        this.owner.unregister('service:store');
        this.owner.register(
            'service:store',
            class extends Service {
                query(type, params) {
                    queries.push([type, params]);
                    return Promise.resolve(page);
                }
            }
        );
        const controller = this.owner.lookup('controller:operations/orders/index');
        controller.model = { deferredOrderQuery: { page: 1, layout: 'map' } };
        controller.useOrders(controller.model);

        assert.strictEqual(controller.orders, null, 'nothing is loaded on the map layout');
        assert.strictEqual(queries.length, 0);

        controller.changeLayout('table');
        controller.changeLayout('map');
        controller.changeLayout('table');
        await controller.loadOrders();

        assert.deepEqual(queries, [['order', { page: 1, layout: 'map' }]], 'one request');
        assert.strictEqual(controller.orders, page);
    });

    test('a new query on the map layout keeps a mounted table showing its rows until the new page arrives', async function (assert) {
        let resolveSecond;
        const first = Object.assign([{ id: 'o1' }], { meta: { total: 1 } });
        const second = Object.assign([{ id: 'o2' }], { meta: { total: 1 } });
        const pages = [Promise.resolve(first), new Promise((resolve) => (resolveSecond = () => resolve(second)))];
        this.owner.unregister('service:store');
        this.owner.register(
            'service:store',
            class extends Service {
                query() {
                    return pages.shift();
                }
            }
        );
        const controller = this.owner.lookup('controller:operations/orders/index');
        controller.useOrders({ deferredOrderQuery: { page: 1 } });
        controller.changeLayout('table');
        await controller.loadOrders();
        controller.changeLayout('map');

        controller.useOrders({ deferredOrderQuery: { page: 2 } });
        assert.strictEqual(controller.orders, first, 'old rows stay');
        assert.true(controller.isLoadingOrders, 'and the table knows a page is on its way');
        resolveSecond();
        await controller.loadOrders();
        assert.strictEqual(controller.orders, second);
        assert.false(controller.isLoadingOrders);
    });

    test('the table and board layouts use the route page as before', function (assert) {
        const controller = this.owner.lookup('controller:operations/orders/index');
        const page = [{ id: 'o1' }];
        controller.model = page;
        controller.useOrders(page);
        assert.strictEqual(controller.orders, page);
        assert.false(controller.isLoadingOrders);
        assert.strictEqual(controller.limit, 50, '50 rows a page');
    });
});
