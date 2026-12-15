import { module, test } from 'qunit';
import { loadScheduledOrders, loadUnscheduledOrders } from '@fleetbase/fleetops-engine/routes/operations/scheduler/index';

function fakeStore(total) {
    const calls = [];
    return {
        calls,
        async query(_model, params) {
            calls.push(params);
            const start = (params.page - 1) * params.limit;
            const records = Array.from({ length: Math.max(0, Math.min(params.limit, total - start)) }, (_, i) => ({ id: start + i }));
            records.meta = { total, last_page: Math.ceil(total / params.limit) };
            return records;
        },
    };
}

module('Unit | Route | operations/scheduler | loading orders', function () {
    test('asks only for the given range, every page of it', async function (assert) {
        const store = fakeStore(230);
        const orders = await loadScheduledOrders(store, new Date('2026-12-14T17:00:00Z'), new Date('2026-12-15T17:00:00Z'), { perPage: 100 });

        assert.strictEqual(orders.length, 230);
        assert.deepEqual(
            store.calls.map((c) => c.page),
            [1, 2, 3]
        );
        assert.true(store.calls.every((c) => c.scheduled_at === '2026-12-14T17:00:00.000Z,2026-12-15T16:59:59.000Z'));
    });

    test('an empty range is one request', async function (assert) {
        const store = fakeStore(0);

        assert.deepEqual(await loadScheduledOrders(store, new Date('2026-12-14T17:00:00Z'), new Date('2026-12-15T17:00:00Z')), []);
        assert.strictEqual(store.calls.length, 1);
    });

    test('unscheduled orders come one page at a time with the total', async function (assert) {
        const store = fakeStore(1846);
        const { orders, total } = await loadUnscheduledOrders(store, { page: 2, query: 'order_1' });

        assert.strictEqual(orders.length, 30);
        assert.strictEqual(total, 1846);
        assert.strictEqual(store.calls.length, 1);
        assert.strictEqual(store.calls[0].scheduled_at_isNull, 1);
        assert.strictEqual(store.calls[0].sort, '-created_at');
        assert.strictEqual(store.calls[0].query, 'order_1');
    });
});
