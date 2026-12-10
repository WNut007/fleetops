import { module, test } from 'qunit';
import OrderDetailsDetailComponent from '@fleetbase/fleetops-engine/components/order/details/detail';

const isWaitingToStart = (resource) => Object.getOwnPropertyDescriptor(OrderDetailsDetailComponent.prototype, 'isWaitingToStart').get.call({ args: { resource } });

module('Unit | Component | order/details/detail', function () {
    test('the dispatched badge goes away once the order moves on', function (assert) {
        assert.true(isWaitingToStart({ dispatched: true, started: false, status: 'dispatched' }));
        assert.true(isWaitingToStart({ dispatched: true, status: 'created' }));
        assert.false(isWaitingToStart({ dispatched: true, started: true, status: 'started' }));
        assert.false(isWaitingToStart({ dispatched: true, started: false, status: 'completed' }));
        assert.false(isWaitingToStart({ dispatched: true, started: false, status: 'canceled' }));
        assert.false(isWaitingToStart({ dispatched: false, status: 'created' }));
        assert.false(isWaitingToStart(undefined));
    });
});
