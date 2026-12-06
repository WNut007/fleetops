import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import Service from '@ember/service';
import EmberObject from '@ember/object';

module('Integration | Component | order/customer-shortcuts', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        const store = this.owner.lookup('service:store');
        this.wh = store.createRecord('place', { id: 'p-wh', name: 'คลัง วังน้อย' });
        this.bigc = store.createRecord('place', { id: 'p-bigc', name: 'Big C บางนา' });
        this.lotus = store.createRecord('place', { id: 'p-lotus', name: 'Lotus พระราม 2' });
        const history = [
            {
                tracking: 'TRK-2',
                created_at: new Date('2026-12-01T09:00:00'),
                notes: null,
                order_config_uuid: null,
                payload: { pickup: this.wh, dropoff: this.bigc, waypoints: [], entities: [{ name: 'น้ำดื่ม', weight: '90', weight_unit: 'kg', meta: { quantity: 12 } }] },
            },
            { tracking: 'TRK-1', created_at: new Date('2026-11-20T09:00:00'), payload: { pickup: this.wh, dropoff: this.lotus, waypoints: [], entities: [] } },
        ];
        this.queries = [];
        const queries = this.queries;
        store.query = (model, params) => {
            queries.push({ model, params });
            return Promise.resolve(history);
        };
        this.owner.register(
            'service:notifications',
            class extends Service {
                info() {}
            }
        );
        this.order = EmberObject.create({ payload: store.createRecord('payload'), notes: null, customer: { id: 'cust-1', name: 'บจก. ตาฮักยาย' } });
    });

    test('shows the last order and saved places, most used first', async function (assert) {
        await render(hbs`<Order::CustomerShortcuts @order={{this.order}} />`);

        assert.deepEqual(this.queries[0].params, { customer: 'cust-1', limit: 20, sort: '-created_at' });
        assert.dom('[data-test-customer-last-order]').includesText('TRK-2');
        assert.dom('[data-test-customer-place]').exists({ count: 3 });
        assert.dom('[data-test-customer-place]').includesText('คลัง วังน้อย', 'the warehouse is used twice: first');
    });

    test('repeat copies the route and items of the last order', async function (assert) {
        await render(hbs`<Order::CustomerShortcuts @order={{this.order}} @onFilled={{fn (mut this.lastFilled)}} />`);

        await click('[data-test-customer-repeat]');

        const payload = this.order.payload;
        assert.strictEqual(payload.pickup.name, 'คลัง วังน้อย');
        assert.strictEqual(payload.dropoff.name, 'Big C บางนา');
        assert.strictEqual(payload.entities.length, 1);
        assert.strictEqual(payload.entities.objectAt(0).name, 'น้ำดื่ม');
        assert.true(payload.entities.objectAt(0).isNew, 'a new item, not the old one');
        assert.strictEqual(this.lastFilled, 'items');
    });

    test('a saved place fills the pickup, then the drop-off, then becomes another stop', async function (assert) {
        await render(hbs`<Order::CustomerShortcuts @order={{this.order}} />`);
        const dropoffButtons = '[data-test-customer-place-dropoff]';

        await click('[data-test-customer-place-pickup]');
        assert.strictEqual(this.order.payload.pickup.name, 'คลัง วังน้อย');

        await click(document.querySelectorAll(dropoffButtons)[1]);
        assert.strictEqual(this.order.payload.dropoff.name, 'Big C บางนา');

        await click(document.querySelectorAll(dropoffButtons)[2]);
        assert.strictEqual(this.order.payload.waypoints.length, 3, 'switched to stops without losing anything');
        assert.strictEqual(this.order.payload.pickup, null);
    });

    test('nothing shows before a customer is picked', async function (assert) {
        this.order.set('customer', null);
        await render(hbs`<Order::CustomerShortcuts @order={{this.order}} />`);
        assert.dom('[data-test-customer-shortcuts]').hasText('');
        assert.strictEqual(this.queries.length, 0);
    });
});
