import { module, test } from 'qunit';
import { lastOrderForm, rememberOrderForm, quickFormHides, ORDER_FORM_ROUTES } from '@fleetbase/fleetops-engine/utils/order-form-switch';

module('Unit | Utility | order-form-switch (round 2 J)', function (hooks) {
    const user = { id: 'user_test_j' };

    hooks.afterEach(function () {
        window.localStorage.removeItem('fleetops:order-form:user_test_j');
    });

    test('the last used form defaults to ฟอร์มด่วน and is remembered per user', function (assert) {
        assert.strictEqual(lastOrderForm(user), 'quick');
        rememberOrderForm(user, 'full');
        assert.strictEqual(lastOrderForm(user), 'full');
        assert.strictEqual(lastOrderForm({ id: 'someone_else' }), 'quick', 'another user keeps their own');
        rememberOrderForm(user, 'import');
        assert.strictEqual(lastOrderForm(user), 'full', 'only the two forms are remembered');
        assert.strictEqual(ORDER_FORM_ROUTES.full, 'console.fleet-ops.operations.order-entry');
    });

    test('quickFormHides: item temperatures and stop time windows', function (assert) {
        assert.false(quickFormHides({ payload: { entities: [{ meta: { quantity: 2 } }], waypoints: [] } }));
        assert.true(quickFormHides({ payload: { entities: [{ meta: { temperature: 'chilled' } }], waypoints: [] } }));
        assert.true(quickFormHides({ payload: { entities: [], waypoints: [{ place: { meta: { time_from: '09:00' } } }] } }));
        assert.false(quickFormHides(null));
    });
});
