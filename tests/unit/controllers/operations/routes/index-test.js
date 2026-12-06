import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';

module('Unit | Controller | operations/routes/index (Part 10 empty state)', function (hooks) {
    setupTest(hooks);

    test('the page links to Orchestrator and the order list', function (assert) {
        const calls = [];
        this.owner.register(
            'service:hostRouter',
            class extends Service {
                transitionTo(route) {
                    calls.push(route);
                }
            }
        );
        const controller = this.owner.lookup('controller:operations/routes/index');

        controller.openOrchestrator();
        controller.openOrders();

        assert.deepEqual(calls, ['console.fleet-ops.operations.orchestrator', 'console.fleet-ops.operations.orders.index']);
    });
});
