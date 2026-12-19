import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';
import openingRecord from '@fleetbase/ember-ui/utils/opening-record';

module('Unit | Route | operations/orders/index/details', function (hooks) {
    setupTest(hooks);

    test('it exists', function (assert) {
        let route = this.owner.lookup('route:operations/orders/index/details');
        assert.ok(route);
    });

    test('the pane waits with its skeleton while a light list record is completed', async function (assert) {
        for (const name of ['hostRouter', 'host-router', 'notifications', 'orderSocketEvents', 'mapManager', 'abilities', 'intl', 'sidebar']) {
            if (!this.owner.hasRegistration?.(`service:${name}`)) this.owner.register(`service:${name}`, class extends Service {});
        }
        const route = this.owner.lookup('route:operations/orders/index/details');
        const controller = { index: { layout: 'table' }, setupDetailsSession: () => assert.step(`session ${openingRecord.isCompleting(order)}`) };
        const order = {
            public_id: 'order_a1',
            meta: { _index_resource: true },
            loadTrackingActivity: async () => assert.step(`activity ${openingRecord.isCompleting(order)}`),
            reload: async () => assert.step(`reload ${openingRecord.isCompleting(order)}`),
        };

        await route.setupController(controller, order);
        order.meta = {};
        await route.setupController(controller, order);

        assert.verifySteps(['activity false', 'reload true', 'session false', 'activity false', 'session false']);
    });

    test('willTransition does not cleanup when switching inside order details tabs', function (assert) {
        const route = this.owner.lookup('route:operations/orders/index/details');

        let stopCalled = false;
        let removeCalled = false;
        let showCalled = false;

        route.orderSocketEvents = {
            stop() {
                stopCalled = true;
            },
        };
        route.leafletMapManager = {
            removeRoutingControl() {
                removeCalled = true;
            },
        };
        route.universe = {
            sidebarContext: {
                show() {
                    showCalled = true;
                },
            },
        };
        route.controllerFor = () => ({
            model: { id: 'order_1' },
            routingControl: { id: 'rc_1' },
        });

        route.willTransition({
            from: { name: 'console.fleet-ops.operations.orders.index.details.virtual' },
            to: { name: 'console.fleet-ops.operations.orders.index.details.index' },
        });

        assert.false(stopCalled);
        assert.false(removeCalled);
        assert.false(showCalled);
    });

    test('willTransition cleans up when leaving the order details route tree', function (assert) {
        const route = this.owner.lookup('route:operations/orders/index/details');

        let stopCalled = false;
        let removeCalled = false;
        let showCalled = false;

        route.orderSocketEvents = {
            stop() {
                stopCalled = true;
            },
        };
        route.leafletMapManager = {
            removeRoutingControl() {
                removeCalled = true;
            },
        };
        route.universe = {
            sidebarContext: {
                show() {
                    showCalled = true;
                },
            },
        };
        route.controllerFor = () => ({
            model: { id: 'order_1' },
            routingControl: { id: 'rc_1' },
        });

        route.willTransition({
            from: { name: 'console.fleet-ops.operations.orders.index.details.index' },
            to: { name: 'console.fleet-ops.operations.orders.index' },
        });

        assert.true(stopCalled);
        assert.true(removeCalled);
        assert.true(showCalled);
    });
});
