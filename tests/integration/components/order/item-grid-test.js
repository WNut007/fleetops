import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, fillIn, click, triggerKeyEvent, findAll } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

module('Integration | Component | order/item-grid', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        const store = this.owner.lookup('service:store');
        this.store = store;
        this.order = { payload: store.createRecord('payload') };
        this.addLines = (count) => {
            for (let i = 1; i <= count; i++) this.order.payload.entities.pushObject(store.createRecord('entity', { name: `Item ${i}`, meta: { quantity: 1, unit_weight: 1 } }));
        };
    });

    async function enter(name, quantity, unitWeight) {
        await fillIn('[data-test-item-grid-entry-name]', name);
        if (quantity) await fillIn('[data-test-item-grid-entry-quantity]', quantity);
        if (unitWeight) await fillIn('[data-test-item-grid-entry-weight]', unitWeight);
        await triggerKeyEvent('[data-test-item-grid-entry-name]', 'keydown', 'Enter');
    }

    test('Enter in the entry row adds a line under it and keeps focus there', async function (assert) {
        await render(hbs`<Order::ItemGrid @resource={{this.order}} />`);

        await enter('น้ำดื่ม 600 มล.', '12', '7.5');
        await enter('ข้าวสาร 5 กก.', '4', '5');

        const entities = this.order.payload.entities;
        assert.strictEqual(entities.length, 2);
        assert.strictEqual(entities.objectAt(0).weight, '90', 'line weight = 12 × 7.5 kg');
        assert.deepEqual(
            findAll('[data-test-item-grid-row]').map((row) => row.dataset.testItemGridRow),
            ['2', '1'],
            'newest first while typing; # stays the line number'
        );
        assert.dom('[data-test-item-grid-entry-name]').hasValue('').isFocused();
        assert.dom('[data-test-item-grid-totals]').includesText('110');
    });

    test('an empty name adds nothing', async function (assert) {
        await render(hbs`<Order::ItemGrid @resource={{this.order}} />`);
        await triggerKeyEvent('[data-test-item-grid-entry-name]', 'keydown', 'Enter');
        assert.strictEqual(this.order.payload.entities.length, 0);
    });

    test('inline edit marks the cell, recalculates, and undo puts it back', async function (assert) {
        this.addLines(1);
        await render(hbs`<Order::ItemGrid @resource={{this.order}} />`);

        await click('[data-test-item-grid-row="1"] [data-test-item-grid-cell="quantity"]');
        await fillIn('[data-test-item-grid-row="1"] [data-ig-field="quantity"] input', '6');
        await triggerKeyEvent('[data-test-item-grid-row="1"] [data-ig-field="quantity"] input', 'keydown', 'Enter');

        assert.dom('[data-test-item-grid-row="1"] [data-test-item-grid-weight]').hasText('6');
        assert.dom('[data-test-item-grid-row="1"] [data-ig-field="quantity"]').hasClass('is-edited');
        assert.dom('[data-test-item-grid-edited]').exists();

        await click('[data-test-item-grid-undo]');
        assert.dom('[data-test-item-grid-row="1"] [data-test-item-grid-weight]').hasText('1');
        assert.dom('[data-test-item-grid-edited]').doesNotExist();
    });

    test('Escape cancels an inline edit', async function (assert) {
        this.addLines(1);
        await render(hbs`<Order::ItemGrid @resource={{this.order}} />`);

        await click('[data-test-item-grid-row="1"] [data-test-item-grid-cell="name"]');
        await fillIn('[data-test-item-grid-row="1"] [data-ig-field="name"] input', 'ผิด');
        await triggerKeyEvent('[data-test-item-grid-row="1"] [data-ig-field="name"] input', 'keydown', 'Escape');

        assert.strictEqual(this.order.payload.entities.objectAt(0).name, 'Item 1');
    });

    test('delete has no confirm and Ctrl+Z brings the line back in place', async function (assert) {
        this.addLines(3);
        await render(hbs`<Order::ItemGrid @resource={{this.order}} />`);

        await click('[data-test-item-grid-delete="2"]');
        assert.deepEqual(
            this.order.payload.entities.map((e) => e.name),
            ['Item 1', 'Item 3']
        );

        await triggerKeyEvent('[data-test-item-grid]', 'keydown', 'Z', { ctrlKey: true });
        assert.deepEqual(
            this.order.payload.entities.map((e) => e.name),
            ['Item 1', 'Item 2', 'Item 3']
        );
    });

    test('bulk: select all across pages, then delete, then undo', async function (assert) {
        this.addLines(120);
        await render(hbs`<Order::ItemGrid @resource={{this.order}} />`);

        assert.dom('[data-test-item-grid-row]').exists({ count: 50 }, '50 per page');
        assert.dom('[data-test-item-grid-pager]').exists();

        await click('.ig-table thead input[type="checkbox"]');
        await click('[data-test-item-grid-select-all]');
        assert.dom('[data-test-item-grid-bulk]').includesText('120');

        await click('[data-test-item-grid-bulk-delete]');
        assert.strictEqual(this.order.payload.entities.length, 0);

        await click('[data-test-item-grid-undo]');
        assert.strictEqual(this.order.payload.entities.length, 120);
        assert.strictEqual(this.order.payload.entities.objectAt(119).name, 'Item 120', 'line order restored');
    });

    test('the # header and the toggle switch between line order and newest first', async function (assert) {
        this.addLines(3);
        await render(hbs`<Order::ItemGrid @resource={{this.order}} />`);

        assert.deepEqual(
            findAll('[data-test-item-grid-row]').map((row) => row.dataset.testItemGridRow),
            ['1', '2', '3']
        );
        await click('[data-test-item-grid-sort]');
        assert.deepEqual(
            findAll('[data-test-item-grid-row]').map((row) => row.dataset.testItemGridRow),
            ['3', '2', '1']
        );
        await click('[data-test-item-grid-mode="line"]');
        assert.dom('[data-test-item-grid-mode="line"]').hasAttribute('aria-pressed', 'true');
    });

    test('temperature choice cell: plain list with swatches, keyboard pick', async function (assert) {
        this.addLines(1);
        await render(hbs`<Order::ItemGrid @resource={{this.order}} />`);

        const cell = '[data-test-item-grid-row="1"] [data-ig-field="temperature"]';
        await click(`${cell} .ig-combo-trigger`);
        assert.dom(`${cell} .ig-combo-search`).doesNotExist('short list: no search');
        assert.dom(`${cell} .ig-swatch`).exists({ count: 3 });

        await triggerKeyEvent(`${cell} .ig-combo`, 'keydown', 'ArrowDown');
        await triggerKeyEvent(`${cell} .ig-combo`, 'keydown', 'Enter');
        assert.strictEqual(this.order.payload.entities.objectAt(0).meta.temperature, 'chilled');
    });

    test('earlier items of the customer are suggested and fill the entry row', async function (assert) {
        const history = this.owner.lookup('service:customer-order-history');
        history.customerId = 'cust-1';
        history.orders = [1, 2, 3].map(() => ({ payload: { entities: [{ name: 'น้ำดื่ม 600 มล.', meta: { unit: 'แพ็ค', unit_weight: 7.5 } }] } }));
        this.order.customer = { id: 'cust-1' };
        await render(hbs`<Order::ItemGrid @resource={{this.order}} />`);

        await fillIn('[data-test-item-grid-entry-name]', 'น้ำ');
        assert.dom('[data-test-item-grid-suggestion]').exists({ count: 1 });
        assert.dom('[data-test-item-grid-suggestion]').includesText('Frequent');

        await triggerKeyEvent('[data-test-item-grid-entry-name]', 'keydown', 'ArrowDown');
        await triggerKeyEvent('[data-test-item-grid-entry-name]', 'keydown', 'Enter');
        assert.dom('[data-test-item-grid-entry-weight]').hasValue('7.5');
        assert.dom('[data-test-item-grid-entry-quantity]').isFocused();
        assert.strictEqual(this.order.payload.entities.length, 0, 'picking a suggestion does not add the line yet');
    });
});
