import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, findAll } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

const names = () => findAll('[data-test-order-customer-name]').map((element) => element.textContent.trim());

module('Integration | Component | order/customer-avatar-stack', function (hooks) {
    setupRenderingTest(hooks);

    test('stops without a customer show the no-customer text, not blank avatars', async function (assert) {
        this.set('waypoints', [{ address: 'A' }, { address: 'B' }]);

        await render(hbs`<Order::CustomerAvatarStack @waypoints={{this.waypoints}} />`);

        assert.dom('[data-test-order-customer]').doesNotExist();
        assert.dom('[data-test-customer-avatar-stack-empty]').exists();
    });

    test('each customer is listed once, with a photo and the name', async function (assert) {
        this.set('waypoints', [
            { address: 'A', customer: { public_id: 'customer_1', name: 'Somchai' } },
            { address: 'B' },
            { address: 'C', customer: { public_id: 'customer_2', name: 'Malee' } },
            { address: 'D', customer: { public_id: 'customer_1', name: 'Somchai' } },
        ]);

        await render(hbs`<Order::CustomerAvatarStack @waypoints={{this.waypoints}} />`);

        assert.deepEqual(names(), ['Somchai', 'Malee']);
        assert.dom('[data-test-order-customer] img').exists({ count: 2 });
        assert.dom('[data-test-customer-avatar-stack-empty]').doesNotExist();
    });

    test('falls back to the order customer when no stop has one', async function (assert) {
        this.set('waypoints', [{ address: 'A' }, { address: 'B' }]);
        this.set('customer', { public_id: 'contact_1', name: 'Kanchana' });

        await render(hbs`<Order::CustomerAvatarStack @waypoints={{this.waypoints}} @fallbackCustomer={{this.customer}} />`);

        assert.deepEqual(names(), ['Kanchana']);
        assert.dom('[data-test-customer-avatar-stack-empty]').doesNotExist();
    });
});
