import { module, test } from 'qunit';
import orderFlowProgress from '@fleetbase/fleetops-engine/utils/order-flow-progress';

const FLOW = {
    created: { code: 'created', status: 'Order Created', activities: ['dispatched'] },
    dispatched: { code: 'dispatched', status: 'Order Dispatched', activities: ['started'] },
    started: { code: 'started', status: 'Order Started', activities: ['delivered', 'failed'] },
    delivered: { code: 'delivered', status: 'Delivered', require_pod: true, complete: true, activities: ['completed'] },
    failed: { code: 'failed', status: 'Delivery failed', activities: [] },
    completed: { code: 'completed', status: 'Order Completed', complete: true, activities: [] },
};

const states = (columns) => columns.map((column) => column.steps.map((step) => `${step.code}:${step.state}`).join(','));

module('Unit | Utility | order-flow-progress', function () {
    test('columns follow the flow; alternatives share a column', function (assert) {
        const columns = orderFlowProgress(FLOW, []);

        assert.deepEqual(
            columns.map((column) => column.steps.map((step) => step.code)),
            [['created'], ['dispatched'], ['started'], ['delivered', 'failed'], ['completed']]
        );
        assert.true(columns[3].steps[0].requirePod);
        assert.true(columns[3].steps[1].isEnd);
        assert.true(columns[3].steps[1].alternatives);
    });

    test('done steps carry their time; the single next step is in progress', function (assert) {
        const columns = orderFlowProgress(FLOW, [
            { code: 'created', created_at: '2026-12-05T08:02:00Z' },
            { code: 'DISPATCHED', created_at: '2026-12-05T08:15:00Z' },
        ]);

        assert.deepEqual(states(columns), ['created:done', 'dispatched:done', 'started:current', 'delivered:pending,failed:pending', 'completed:pending']);
        assert.strictEqual(columns[1].steps[0].at, '2026-12-05T08:15:00Z', 'codes match case-insensitively');
    });

    test('several possible next steps are pending, not in progress', function (assert) {
        const columns = orderFlowProgress(FLOW, [
            { code: 'created', created_at: '2026-12-05T08:02:00Z' },
            { code: 'dispatched', created_at: '2026-12-05T08:15:00Z' },
            { code: 'started', created_at: '2026-12-05T08:40:00Z' },
        ]);

        assert.deepEqual(states(columns).slice(3), ['delivered:pending,failed:pending', 'completed:pending']);
    });

    test('the alternative not taken is skipped; a finished order has nothing in progress', function (assert) {
        const statuses = [
            { code: 'created', created_at: '2026-12-05T08:02:00Z' },
            { code: 'dispatched', created_at: '2026-12-05T08:15:00Z' },
            { code: 'started', created_at: '2026-12-05T08:40:00Z' },
            { code: 'delivered', created_at: '2026-12-05T11:00:00Z' },
        ];

        assert.deepEqual(states(orderFlowProgress(FLOW, statuses)).slice(3), ['delivered:done,failed:skipped', 'completed:current']);
        assert.deepEqual(states(orderFlowProgress(FLOW, statuses, { ended: true })).slice(3), ['delivered:done,failed:skipped', 'completed:skipped']);
    });

    test('no flow, no columns; loops stop', function (assert) {
        assert.deepEqual(orderFlowProgress(null, []), []);
        const loop = { a: { code: 'a', activities: ['b'] }, b: { code: 'b', activities: ['a'] } };
        assert.deepEqual(
            orderFlowProgress(loop, []).map((column) => column.steps.map((step) => step.code)),
            [['a'], ['b']]
        );
    });
});
