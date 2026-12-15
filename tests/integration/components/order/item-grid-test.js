import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, fillIn, click, triggerKeyEvent, triggerEvent, findAll } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { A } from '@ember/array';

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

    test('a row opens with every field; a click outside closes it and keeps what was typed', async function (assert) {
        this.addLines(2);
        await render(hbs`<p class="outside">x</p><Order::ItemGrid @resource={{this.order}} />`);

        await click('[data-test-item-grid-row="1"] [data-test-item-grid-weight]');
        assert.dom('[data-test-item-grid-row="1"] input:not([type="checkbox"])').exists({ count: 3 });
        assert.dom('[data-test-item-grid-row="1"] [data-ig-field="name"] input').isFocused();

        await click('[data-test-item-grid-row="2"] [data-test-item-grid-weight]');
        assert.dom('tr.is-editing').exists({ count: 1 });
        const input = document.querySelector('[data-test-item-grid-row="2"] [data-ig-field="name"] input');
        input.value = 'น้ำ';
        await click('.outside');
        assert.dom('tr.is-editing').doesNotExist();
        assert.strictEqual(this.order.payload.entities.objectAt(1).name, 'น้ำ');
    });

    test('"+ เพิ่มแถว" opens a row at the end; left without a name it is dropped', async function (assert) {
        this.addLines(1);
        await render(hbs`<p class="outside">x</p><Order::ItemGrid @resource={{this.order}} />`);

        await click('[data-test-item-grid-add-row]');
        assert.dom('[data-test-item-grid-row="2"]').hasClass('is-editing');
        await click('.outside');
        assert.strictEqual(this.order.payload.entities.length, 1);

        await click('[data-test-item-grid-add-row]');
        await fillIn('[data-test-item-grid-row="2"] [data-ig-field="name"] input', 'ใหม่');
        await triggerKeyEvent('[data-test-item-grid-row="2"] [data-ig-field="name"] input', 'keydown', 'Enter');
        assert.deepEqual(
            this.order.payload.entities.map((e) => e.name),
            ['Item 1', 'ใหม่']
        );
        await click('[data-test-item-grid-undo]');
        assert.strictEqual(this.order.payload.entities.length, 1);
    });

    test('a header sorts the lines themselves and a line can be dragged; undo restores the order', async function (assert) {
        this.addLines(11);
        await render(hbs`<Order::ItemGrid @resource={{this.order}} />`);
        const names = () => this.order.payload.entities.map((e) => e.name);

        await click('[data-test-item-grid-sort-by="item"]');
        assert.strictEqual(names()[10], 'Item 11', 'numbers by value');
        await click('[data-test-item-grid-sort-by="item"]');
        assert.strictEqual(names()[0], 'Item 11');
        assert.strictEqual(names().length, 11);
        await click('[data-test-item-grid-undo]');
        assert.strictEqual(names()[0], 'Item 1');

        await triggerEvent('[data-test-item-grid-row="3"]', 'dragstart');
        await triggerEvent('[data-test-item-grid-row="1"]', 'dragover');
        await triggerEvent('[data-test-item-grid-row="1"]', 'drop');
        assert.deepEqual(names().slice(0, 3), ['Item 3', 'Item 1', 'Item 2']);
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
        assert.dom('[data-test-item-grid-bulk-confirm]').exists('asks inside the bar');
        assert.strictEqual(this.order.payload.entities.length, 120, 'nothing deleted before the answer');
        await click('[data-test-item-grid-bulk-delete-yes]');
        assert.strictEqual(this.order.payload.entities.length, 0);
        assert.dom('[data-test-item-grid-bulk]').doesNotExist('nothing left selected: the toolbar is back');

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
        assert.dom('[data-test-item-grid-combo-pop] .ig-swatch').exists({ count: 3 });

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

    test('choice lists and suggestions open in the shared top layer, outside the grid scroll frame', async function (assert) {
        this.addLines(2);
        await render(hbs`<div style="height:140px;overflow:auto"><Order::ItemGrid @resource={{this.order}} /></div>`);

        const cell = '[data-test-item-grid-row="2"] [data-ig-field="unit"]';
        await click(`${cell} .ig-combo-trigger`);
        const pop = document.querySelector('[data-test-item-grid-combo-pop]');
        assert.ok(pop, 'unit list is open');
        assert.notOk(pop.closest('[data-test-item-grid]'), 'not inside the grid');
        assert.notOk(pop.closest('.ig-table-wrap'), 'not inside the scroll frame');
        assert.strictEqual(getComputedStyle(pop).position, 'fixed');
        assert.dom(`${cell} .ig-combo-trigger`).hasAttribute('aria-expanded', 'true');

        // search box in the list keeps the combo open; Enter picks and closes
        assert.dom('[data-test-item-grid-combo-pop] .ig-combo-search').isFocused();
        await fillIn('[data-test-item-grid-combo-pop] .ig-combo-search', 'กล่อง');
        await triggerKeyEvent('[data-test-item-grid-combo-pop] .ig-combo-search', 'keydown', 'Enter');
        assert.strictEqual(this.order.payload.entities.objectAt(1).meta.unit, 'กล่อง');
        assert.dom('[data-test-item-grid-combo-pop]').doesNotExist('closed after the pick');
        assert.dom(`${cell} .ig-combo-trigger`).isFocused('focus back on the cell');

        // the same while another cell of the row is being edited
        await click('[data-test-item-grid-row="2"] [data-test-item-grid-cell="quantity"]');
        await click(`${cell} .ig-combo-trigger`);
        assert.notOk(document.querySelector('[data-test-item-grid-combo-pop]').closest('[data-test-item-grid]'), 'edit state: still in the top layer');
        await triggerKeyEvent('[data-test-item-grid-combo-pop] .ig-combo-search', 'keydown', 'Escape');
        assert.dom('[data-test-item-grid-combo-pop]').doesNotExist('Escape closes');
    });

    test('bulk bar: replaces the toolbar row, moves rows to a stop from its menu, keeps the selection, undo', async function (assert) {
        const entities = A([1, 2, 3, 4].map((i) => this.store.createRecord('entity', { name: `Item ${i}`, meta: { quantity: 1 } })));
        this.order = { payload: { entities, waypoints: [{ place: { id: 'p-a', name: 'Pickup' } }, { place: { id: 'p-b', name: 'โกดัง ดอนเมือง' } }] } };
        await render(hbs`<Order::ItemGrid @resource={{this.order}} />`);
        assert.dom('[data-test-item-grid-search]').exists();

        await click('[data-test-item-grid-check="1"]');
        await click('[data-test-item-grid-check="3"]', { shiftKey: true });
        assert.dom('[data-test-item-grid-bulk-count]').includesText('3', 'Shift+click selects the range 1-3');
        assert.dom('[data-test-item-grid-search]').doesNotExist('the bar takes the toolbar row');
        assert.true(document.querySelector('[data-test-item-grid-select-page]').indeterminate, 'header checkbox: partial page');

        await click('[data-test-item-grid-bulk-stop] button');
        const pop = document.querySelector('[data-test-item-grid-combo-pop]');
        assert.notOk(pop.closest('[data-test-item-grid]'), 'menu in the top layer');
        const options = [...pop.querySelectorAll('[role="option"]')].map((o) => o.textContent.trim());
        assert.strictEqual(options.length, 3, 'two stops + no drop-off');
        await click(pop.querySelectorAll('[role="option"]')[1]);
        assert.deepEqual(
            [0, 1, 2, 3].map((i) => entities.objectAt(i).destination_uuid ?? null),
            ['p-b', 'p-b', 'p-b', null]
        );
        assert.dom('[data-test-item-grid-toast-label]').includesText('โกดัง ดอนเมือง');
        assert.dom('[data-test-item-grid-bulk-count]').includesText('3', 'selection stays');

        await click('[data-test-item-grid-undo]');
        assert.deepEqual(
            [0, 1, 2].map((i) => entities.objectAt(i).destination_uuid ?? null),
            [null, null, null],
            'undo'
        );

        await triggerKeyEvent('[data-test-item-grid-check="1"]', 'keydown', 'Escape');
        assert.dom('[data-test-item-grid-bulk]').doesNotExist('Esc clears the selection');
    });
});
