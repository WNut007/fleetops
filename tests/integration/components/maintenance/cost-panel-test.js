import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click, fillIn } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

module('Integration | Component | maintenance/cost-panel', function (hooks) {
    setupRenderingTest(hooks);

    test('line items are edited in place, totals follow, an empty new row is dropped', async function (assert) {
        this.resource = this.owner.lookup('service:store').createRecord('maintenance', { currency: 'THB', labor_cost: '1000', tax: '0', line_items: [{ description: 'Oil', quantity: 2, unit_cost: 500 }] });
        await render(hbs`<p class="outside">x</p><Maintenance::CostPanel @resource={{this.resource}} />`);

        await click('[data-test-entry-grid-row="0"]');
        await fillIn('[data-test-entry-grid-cell="quantity"] input', '3');
        assert.strictEqual(this.resource.line_items[0].quantity, 3);
        assert.strictEqual(this.resource.parts_cost, '1500');
        assert.strictEqual(this.resource.total_cost, '2500');

        await click('[data-test-entry-grid-add]');
        assert.strictEqual(this.resource.line_items.length, 2);
        await click('.outside');
        assert.strictEqual(this.resource.line_items.length, 1);
    });
});
