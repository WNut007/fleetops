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

    test('leaving the route drops the table reference and the mounted layouts', function (assert) {
        const controller = this.owner.lookup('controller:operations/orders/index');
        controller.table = { id: 'table' };
        controller.changeLayout('table');

        controller.resetKeepAlive();

        assert.strictEqual(controller.table, null);
        assert.deepEqual(controller.mountedLayouts, { map: false, table: false, kanban: false });
        assert.strictEqual(controller.prerenderRows, null);
    });
});
