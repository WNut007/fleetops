import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';
import { setupIntl } from 'ember-intl/test-support';

class StubService extends Service {}

function order(attrs = {}) {
    return {
        order_config_uuid: 'cfg-1',
        type: 'transport',
        order_config: { name: 'Transport' },
        customer: { name: 'บจก. ตาฮักยาย' },
        internal_id: 'PO-1',
        notes: null,
        payload: { pickup: { name: 'คลัง A' }, dropoff: { name: 'Big C' }, waypoints: [], entities: [] },
        ...attrs,
    };
}

module('Unit | Controller | operations/order-entry', function (hooks) {
    setupTest(hooks);
    setupIntl(hooks, 'th-th');

    hooks.beforeEach(function () {
        for (const name of ['hostRouter', 'loader', 'universe', 'orderImport', 'events']) {
            if (!this.owner.hasRegistration(`service:${name}`)) this.owner.register(`service:${name}`, StubService);
        }
        this.controller = this.owner.lookup('controller:operations/order-entry');
    });

    test('a complete order has nothing missing; customer and route are ticked, items not yet', function (assert) {
        this.controller.order = order();

        assert.deepEqual(this.controller.missing, []);
        const byKey = Object.fromEntries(this.controller.sections.map((s) => [s.key, s]));
        assert.true(byKey.customer.complete);
        assert.true(byKey.route.complete);
        assert.false(byKey.items.complete, 'no items yet');
        assert.true(byKey.service.optional);
    });

    test('missing order type, pickup and drop-off are listed per section', function (assert) {
        this.controller.order = order({ order_config_uuid: null, payload: { pickup: null, dropoff: null, waypoints: [], entities: [] } });

        assert.deepEqual(
            this.controller.missing.map((m) => m.section),
            ['customer', 'route', 'route']
        );
    });

    test('two or more waypoints replace pickup + drop-off', function (assert) {
        this.controller.order = order({ payload: { pickup: null, dropoff: null, waypoints: [{ place: { name: 'A' } }, { place: { name: 'B' } }], entities: [] } });

        assert.deepEqual(this.controller.missing, []);
        assert.strictEqual(this.controller.stops.length, 2);
    });

    test('collapsed sections summarise as chips', function (assert) {
        this.controller.order = order({
            payload: {
                pickup: { name: 'คลัง A' },
                dropoff: { name: 'Big C' },
                waypoints: [],
                entities: [
                    { weight: 500, weight_unit: 'kg' },
                    { weight: 2, weight_unit: 't' },
                ],
            },
        });
        this.controller.collapseAll();

        const byKey = Object.fromEntries(this.controller.sections.map((s) => [s.key, s]));
        assert.true(byKey.customer.collapsed);
        assert.deepEqual(
            byKey.route.chips.map((c) => c.text),
            ['A คลัง A', 'B Big C']
        );
        assert.strictEqual(byKey.items.chips.length, 2, 'count + weight');
        assert.strictEqual(this.controller.totalWeight, 2500);
        assert.deepEqual(byKey.service.chips, [], 'empty optional section has no chips');

        this.controller.expandAll();
        assert.false(this.controller.sections[0].collapsed);
    });

    test('leaving a complete section collapses it; an incomplete one stays open', function (assert) {
        this.controller.order = order();
        this.controller.onSectionFocus('customer');

        this.controller.onSectionFocus('route');
        assert.true(this.controller.collapsed.customer, 'complete customer section collapsed');

        this.controller.onSectionFocus('items');
        assert.true(this.controller.collapsed.route);

        this.controller.onSectionFocus('service');
        assert.notOk(this.controller.collapsed.items, 'items has no entities: stays open');
    });

    test('scroll-spy moving the active tab never collapses a section; focus does', function (assert) {
        this.controller.order = order();
        this.controller.onSectionFocus('customer');
        // the header's scroll-spy only sets activeSection
        this.controller.activeSection = 'items';
        assert.notOk(this.controller.collapsed.customer, 'scrolling past does not collapse');
        this.controller.onSectionFocus('route');
        assert.true(this.controller.collapsed.customer, 'focus leaving the complete section collapses it');
        assert.strictEqual(this.controller.activeSection, 'route');
    });

    test('maximise toggles one section and Escape restores it', function (assert) {
        this.controller.order = order();
        this.controller.collapsed = { items: true };

        this.controller.toggleMaximise('items');
        assert.strictEqual(this.controller.maximised, 'items');
        assert.false(this.controller.collapsed.items, 'a maximised section is expanded');

        const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
        this.controller.onKeydown(event);
        assert.strictEqual(this.controller.maximised, null);
        assert.true(event.defaultPrevented);
    });

    test('Ctrl+S keeps the draft for the next visit', function (assert) {
        this.controller.order = order();
        const event = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true });

        this.controller.onKeydown(event);

        assert.true(this.controller.draftKept);
        assert.true(event.defaultPrevented, 'the browser save dialog is not opened');
        this.controller.teardown();
        assert.ok(this.controller.order, 'the kept draft survives leaving the page');
    });
});
