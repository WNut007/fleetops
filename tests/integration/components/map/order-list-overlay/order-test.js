import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { setupIntl } from 'ember-intl/test-support';

const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000);

const ORDER = {
    id: 'order_1',
    public_id: 'order_1',
    tracking: 'DSV4065372113TH',
    status: 'started',
    driver_assigned_uuid: 'drv-1',
    driver_assigned: { id: 'drv-1', name: 'Kitti Boonma', online: true, updated_at: hoursAgo(3) },
    customer: null,
    tracker_data: { progress: { percentage: 40 } },
    payload: {
        isMultiDrop: false,
        pickup: { name: 'Shop 1', street1: 'Rangsit-Nakhon Nayok Rd 10110', district: 'Thanyaburi', country: 'TH' },
        dropoff: { name: 'Shop 3', street1: 'Vibhavadi Rangsit Rd', district: 'Don Mueang', postal_code: '10210' },
    },
    loadTrackerData() {
        return Promise.resolve();
    },
};

module('Integration | Component | map/order-list-overlay/order', function (hooks) {
    setupRenderingTest(hooks);
    setupIntl(hooks, 'en-us');

    test('an order with a driver: tracking, status pill, short route, progress, driver, stale-GPS chip', async function (assert) {
        this.set('order', ORDER);

        await render(hbs`<Map::OrderListOverlay::Order @order={{this.order}} @index={{1}} @staleAfterSeconds={{300}} />`);

        assert.dom('[data-test-order-card-tracking]').hasText('DSV4065372113TH');
        assert.dom('[data-test-order-card-status]').hasText('Started');
        assert.dom('[data-test-order-card-status]').hasClass('sc-status-pill--progress');
        assert.dom('[data-test-order-card-pickup]').hasText('Shop 1 · Rangsit-Nakhon Nayok Rd, Thanyaburi', 'no postcode or country');
        assert.dom('[data-test-order-card-dropoff]').hasText('Shop 3 · Vibhavadi Rangsit Rd, Don Mueang');
        assert.dom('[data-test-order-card-progress]').hasAttribute('data-test-order-card-progress', '40');
        assert.dom('[data-test-order-card-driver]').hasText('Kitti Boonma');
        assert.dom('[data-test-order-card-gps-stale]').hasText('GPS not updated 3 hr');
        assert.dom('[data-test-order-card-no-driver]').doesNotExist();
        assert.dom('[data-test-order-card-more]').doesNotExist('collapsed by default');
    });

    test('an unassigned order: "No driver yet · Assign" opens assign; waiting pill; no progress without tracker data', async function (assert) {
        const assigned = [];
        this.set('order', { ...ORDER, status: 'created', driver_assigned_uuid: null, driver_assigned: null, tracker_data: null });
        this.set('assign', (order) => assigned.push(order.public_id));

        await render(hbs`<Map::OrderListOverlay::Order @order={{this.order}} @index={{4}} @onAssign={{this.assign}} />`);

        assert.dom('[data-test-order-card-no-driver]').hasText('No driver yet');
        assert.dom('[data-test-order-card-status]').hasText('To assign');
        assert.dom('[data-test-order-card-status]').hasClass('sc-status-pill--closed');
        assert.dom('[data-test-order-card-gps-stale]').doesNotExist();
        assert.dom('[data-test-order-card-progress]').doesNotExist('the bar is hidden without progress');

        await click('[data-test-order-card-assign]');
        assert.deepEqual(assigned, ['order_1']);
    });

    test('a fresh GPS position shows no chip', async function (assert) {
        this.set('order', { ...ORDER, driver_assigned: { ...ORDER.driver_assigned, updated_at: new Date() } });
        await render(hbs`<Map::OrderListOverlay::Order @order={{this.order}} @index={{1}} @staleAfterSeconds={{300}} />`);
        assert.dom('[data-test-order-card-gps-stale]').doesNotExist();
    });

    test('checkbox selects; caret and card click expand; expanded shows customer fallback and actions', async function (assert) {
        const calls = [];
        this.set('order', { ...ORDER, customer: { name: null, phone: '+66 92 258 0001' } });
        this.set('expanded', false);
        this.set('select', (order) => calls.push(`select:${order.public_id}`));
        this.set('expand', (order) => {
            calls.push(`expand:${order.public_id}`);
            this.set('expanded', !this.expanded);
        });
        this.set('open', (order) => calls.push(`open:${order.public_id}`));
        this.set('showOnMap', (order) => calls.push(`map:${order.public_id}`));

        await render(hbs`<Map::OrderListOverlay::Order
            @order={{this.order}}
            @index={{1}}
            @isExpanded={{this.expanded}}
            @onToggleSelect={{this.select}}
            @onToggleExpand={{this.expand}}
            @onOpen={{this.open}}
            @onShowOnMap={{this.showOnMap}}
        />`);

        await click('[data-test-order-card-select]');
        assert.deepEqual(calls, ['select:order_1'], 'the checkbox selects without expanding');

        await click('[data-test-order-card-expand]');
        assert.dom('[data-test-order-card-more]').exists();
        assert.dom('[data-test-order-card-expand]').hasAttribute('aria-expanded', 'true');
        assert.dom('[data-test-order-card-customer]').hasText('No customer');
        assert.dom('[data-test-order-card-phone]').hasText('+66 92 258 0001');

        await click('[data-test-order-card-show-on-map]');
        await click('[data-test-order-card-details]');

        await click('[data-test-order-card-tracking]');
        assert.dom('[data-test-order-card-more]').doesNotExist('a click on the card collapses it again');
        assert.deepEqual(calls, ['select:order_1', 'expand:order_1', 'map:order_1', 'open:order_1', 'expand:order_1']);
    });

    test('a selected card is tinted, never a solid fill, and its checkbox is checked', async function (assert) {
        this.set('order', ORDER);
        await render(hbs`<Map::OrderListOverlay::Order @order={{this.order}} @index={{1}} @isSelected={{true}} />`);
        assert.dom('[data-test-order-card]').hasClass('is-selected');
        assert.dom('[data-test-order-card-select]').isChecked();
    });
});
