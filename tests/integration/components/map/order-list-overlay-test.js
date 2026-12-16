import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { setupIntl } from 'ember-intl/test-support';
import Service from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';

const order = (id, extra = {}) => ({
    id,
    public_id: id,
    tracking: `TRK-${id}`,
    status: 'started',
    driver_assigned_uuid: 'd1',
    driver_assigned: { id: 'd1', name: 'Driver One', online: true },
    payload: {},
    ...extra,
});

// The panel's service: what the panel reads, and the calls it makes
class StubOverlay extends Service {
    @tracked isOpen = true;
    @tracked loaded = true;
    @tracked filter = 'all';
    @tracked orders = [order('o1'), order('o2'), order('o3', { status: 'created', driver_assigned_uuid: null, driver_assigned: null })];
    @tracked total = 2446;
    @tracked filterCounts = { all: 2446, assigned: 2000, unassigned: 446, gps_stale: 12 };
    @tracked selectedOrders = [];
    @tracked expandedOrderId = null;
    @tracked fleets = [];
    @tracked staleAfterSeconds = 300;
    width = 400;
    calls = [];
    load = { isRunning: false };
    reloadList = { isRunning: false, perform: () => this.calls.push('reload') };
    loadMore = { isRunning: false };
    searchTask = { isRunning: false };
    get hasMore() {
        return false;
    }
    @action handleLoad() {}
    @action close() {}
    @action setFilter(filter) {
        this.calls.push(`filter:${filter}`);
        this.filter = filter;
    }
    @action setSearch() {}
    @action toggleSelectOrder(o) {
        const exists = this.selectedOrders.includes(o);
        this.selectedOrders = exists ? this.selectedOrders.filter((x) => x !== o) : [...this.selectedOrders, o];
    }
    @action clearSelection() {
        this.selectedOrders = [];
    }
    @action toggleExpanded(o) {
        this.expandedOrderId = this.expandedOrderId === o.public_id ? null : o.public_id;
    }
    @action toggleDriverJobs() {}
    isSelected(o) {
        return this.selectedOrders.includes(o);
    }
}

class StubOrderActions extends Service {
    calls = [];
    transition = { view: () => {}, create: () => {} };
    bulkDelete(selected, options) {
        this.calls.push(['delete', selected.map((o) => o.public_id)]);
        return options.onSuccess();
    }
    bulkCancel(selected, options) {
        this.calls.push(['cancel', selected.map((o) => o.public_id)]);
        return options.onSuccess();
    }
    assignDriver() {}
}

module('Integration | Component | map/order-list-overlay', function (hooks) {
    setupRenderingTest(hooks);
    setupIntl(hooks, 'en-us');

    hooks.beforeEach(function () {
        this.owner.register('service:order-list-overlay', StubOverlay);
        this.owner.register('service:order-actions', StubOrderActions);
        this.owner.register(
            'service:host-router',
            class extends Service {
                currentRouteName = 'console.fleet-ops.operations.orders.index';
                transitionTo() {}
            }
        );
        this.overlay = this.owner.lookup('service:order-list-overlay');
        this.orderActions = this.owner.lookup('service:order-actions');
    });

    test('title with the separated count, pills, one card per order', async function (assert) {
        await render(hbs`<Map::OrderListOverlay />`);

        assert.dom('[data-test-order-panel-count]').hasText('2,446 orders');
        assert.dom('[data-test-order-filter]').exists({ count: 4 });
        assert.dom('[data-test-order-filter="all"]').hasAttribute('aria-pressed', 'true');
        assert.dom('[data-test-order-filter="all"]').hasClass('is-selected');
        assert.deepEqual(
            [...document.querySelectorAll('[data-test-order-filter-count]')].map((count) => count.textContent.trim()),
            ['2,446', '2,000', '446', '12'],
            'each pill shows its count'
        );
        assert.dom('[data-test-order-card]').exists({ count: 3 });
        assert.dom('[data-test-order-selection-bar]').doesNotExist('no bar without a selection');
    });

    test('a pill asks the service for that filter (server-side) and clears the selection', async function (assert) {
        await render(hbs`<Map::OrderListOverlay />`);
        await click('[data-test-order-card="o1"] [data-test-order-card-select]');

        await click('[data-test-order-filter="gps_stale"]');

        assert.deepEqual(this.overlay.calls, ['filter:gps_stale']);
        assert.dom('[data-test-order-filter="gps_stale"]').hasAttribute('aria-pressed', 'true');
        assert.dom('[data-test-order-selection-bar]').doesNotExist();
    });

    test('selection bar: count, delete and cancel go through the confirm modal with the selected orders, clear', async function (assert) {
        await render(hbs`<Map::OrderListOverlay />`);

        await click('[data-test-order-card="o1"] [data-test-order-card-select]');
        await click('[data-test-order-card="o2"] [data-test-order-card-select]');

        assert.dom('[data-test-order-selection-bar]').exists();
        assert.dom('[data-test-order-selection-count]').hasText('2 selected');
        assert.dom('[data-test-order-card="o1"]').hasClass('is-selected');

        await click('[data-test-order-selection-delete]');
        assert.deepEqual(this.orderActions.calls, [['delete', ['o1', 'o2']]], 'bulk delete (its modal confirms with the count)');
        assert.deepEqual(this.overlay.calls, ['reload'], 'the list reloads after the delete');
        assert.dom('[data-test-order-selection-bar]').doesNotExist('the selection is cleared');

        await click('[data-test-order-card="o3"] [data-test-order-card-select]');
        await click('[data-test-order-selection-cancel]');
        assert.deepEqual(this.orderActions.calls.at(-1), ['cancel', ['o3']]);

        await click('[data-test-order-card="o1"] [data-test-order-card-select]');
        await click('[data-test-order-selection-clear]');
        assert.dom('[data-test-order-selection-bar]').doesNotExist();
    });

    test('expand / collapse: one card at a time', async function (assert) {
        await render(hbs`<Map::OrderListOverlay />`);

        await click('[data-test-order-card="o1"] [data-test-order-card-expand]');
        assert.dom('[data-test-order-card-more]').exists({ count: 1 });
        assert.dom('[data-test-order-card="o1"] [data-test-order-card-more]').exists();

        await click('[data-test-order-card="o2"] [data-test-order-card-expand]');
        assert.dom('[data-test-order-card-more]').exists({ count: 1 });
        assert.dom('[data-test-order-card="o2"] [data-test-order-card-more]').exists();

        await click('[data-test-order-card="o2"] [data-test-order-card-expand]');
        assert.dom('[data-test-order-card-more]').doesNotExist();
    });
});
