import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { setupIntl } from 'ember-intl/test-support';

// Each route card (and each order in it) shows the road profile the planner used: truck or car.
const order = (id) => ({ public_id: id, tracking: id.toUpperCase(), type: 'transport' });
const group = (id, name, profile, color, orderId) => ({
    vehicle: { public_id: id, display_name: name },
    driver: null,
    profile,
    routeColor: color,
    summary: {},
    orders: [{ order: order(orderId), profile, _labelledStops: [] }],
});
const PLAN = [group('v_six', '6-wheel 1', 'truck', '#f00', 'o1'), group('v_van', 'Pickup 1', 'auto', '#0f0', 'o2'), group('v_old', 'Greedy plan', null, '#00f', 'o3')];

module('Integration | Component | orchestrator/plan-viewer route profile', function (hooks) {
    setupRenderingTest(hooks);
    setupIntl(hooks, 'en-us');

    test('route cards and their orders show truck or car routing, nothing when the engine gave none', async function (assert) {
        this.setProperties({ plan: PLAN, noop() {}, fmt: () => '' });
        await render(
            hbs`<Orchestrator::PlanViewer @planByVehicle={{this.plan}} @unassignedAfterRun={{(array)}} @onDropOnVehicle={{this.noop}} @onDragOver={{this.noop}} @onAssignedOrderDragStart={{this.noop}} @onCalendarReady={{this.noop}} @onDismissMessage={{this.noop}} @formatDuration={{this.fmt}} @formatDistance={{this.fmt}} @formatUnixTime={{this.fmt}} @formatTimeWindow={{this.fmt}} @getStopLabel={{this.fmt}} />`
        );

        const cards = [...document.querySelectorAll('.vehicle-route-card')];
        assert.strictEqual(cards.length, 3);
        assert.dom('[data-test-route-profile="truck"]', cards[0]).hasText('Truck route');
        assert.dom('[data-test-route-profile="auto"]', cards[1]).hasText('Car route');
        assert.dom('[data-test-route-profile]', cards[2]).doesNotExist('no profile, no badge');
        assert.dom('[data-test-route-profile="truck"]', cards[0]).hasAttribute('title', /6 wheels and up/);

        await click('.vehicle-route-card[data-vehicle-id="v_six"] > div');
        assert.dom('[data-test-route-profile="truck"]', cards[0]).exists({ count: 2 }, 'expanded: the order shows it too');
    });
});
