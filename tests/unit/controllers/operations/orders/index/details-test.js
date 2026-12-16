import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Controller from '@ember/controller';
import Service from '@ember/service';

module('Unit | Controller | operations/orders/index/details', function (hooks) {
    setupTest(hooks);

    hooks.beforeEach(function () {
        // The engine host provides these; the dummy app does not.
        this.owner.register('service:hostRouter', class extends Service {});
        this.owner.register('controller:operations.orders.index', class extends Controller {});
    });

    test('it exists', function (assert) {
        let controller = this.owner.lookup('controller:operations/orders/index/details');
        assert.ok(controller);
    });

    test('the overview tab links to the current order explicitly', function (assert) {
        const controller = this.owner.lookup('controller:operations/orders/index/details');
        controller.model = { public_id: 'order_abc123' };

        const [overview] = controller.tabs;

        assert.strictEqual(overview.route, 'operations.orders.index.details.index');
        assert.strictEqual(overview.model, 'order_abc123');
    });

    test('an order opened from the table stays beside the table; from the map it uses the map', async function (assert) {
        const controller = this.owner.lookup('controller:operations/orders/index/details');
        const calls = [];
        controller.setupRealtime = async () => calls.push('realtime');
        controller.showOnMap = async () => calls.push('map');
        controller.index = { layout: 'table', changeLayout: (mode) => calls.push('layout ' + mode) };

        await controller.setupDetailsSession();
        assert.deepEqual(calls, ['realtime'], 'the layout is left alone');
        controller.index.onMapShown();
        assert.deepEqual(calls, ['realtime', 'map'], 'the route is drawn when the user switches to the map');

        calls.length = 0;
        controller.index = { layout: 'map', changeLayout: (mode) => calls.push('layout ' + mode) };
        await controller.setupDetailsSession();
        assert.deepEqual(calls, ['layout map', 'realtime', 'map']);
    });

    test('refreshDetails refreshes only the order details route', async function (assert) {
        const controller = this.owner.lookup('controller:operations/orders/index/details');
        const route = this.owner.lookup('route:operations/orders/index/details');
        let refreshed = 0;
        route.refresh = () => {
            refreshed++;
            return Promise.resolve();
        };
        controller.hostRouter.refresh = () => assert.ok(false, 'the whole route tree is not refreshed');

        await controller.refreshDetails();

        assert.strictEqual(refreshed, 1);
    });

    test('refreshDetails ignores a refresh superseded by another transition', async function (assert) {
        const controller = this.owner.lookup('controller:operations/orders/index/details');
        const route = this.owner.lookup('route:operations/orders/index/details');
        const aborted = new Error('TransitionAborted');
        aborted.name = 'TransitionAborted';
        route.refresh = () => Promise.reject(aborted);

        await controller.refreshDetails();

        assert.ok(true, 'the aborted transition does not reject');
    });

    test('refreshDetails rethrows other errors', async function (assert) {
        const controller = this.owner.lookup('controller:operations/orders/index/details');
        const route = this.owner.lookup('route:operations/orders/index/details');
        route.refresh = () => Promise.reject(new Error('boom'));

        await assert.rejects(controller.refreshDetails(), /boom/);
    });

    test('a closed order keeps its permitted actions disabled with the reason (Part 10)', function (assert) {
        const controller = this.owner.lookup('controller:operations/orders/index/details');
        controller.intl.t = (key) => key;
        controller.orderPresentation.isHidden = () => false;
        controller.abilities.can = () => true;
        controller.model = { public_id: 'order_abc123', status: 'canceled', order_config: null, has_driver_assigned: false, hasActiveStatus: false };

        const items = controller.actionButtons.flatMap((button) => button.items ?? [button]);
        const byId = Object.fromEntries(items.filter((item) => item.id).map((item) => [item.id, item]));

        for (const id of ['edit-order-details', 'update-activity', 'cancel']) {
            assert.true(byId[id].disabled, `${id} is disabled`);
            assert.strictEqual(byId[id].disabledReason, 'fleetops-ui.js.controllers.operations.orders.index.details.disabled-closed', `${id} says why`);
        }
        assert.true(byId['assign-driver'].disabled);
        assert.strictEqual(byId['assign-driver'].disabledReason, 'fleetops-ui.js.controllers.operations.orders.index.details.disabled-not-active');
    });
});
