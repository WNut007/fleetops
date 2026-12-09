import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

module('Integration | Component | order/customer-add-option', function (hooks) {
    setupRenderingTest(hooks);

    test('the last list row closes the list and asks for a new customer with the typed text', async function (assert) {
        const calls = [];
        let closed = 0;
        this.set('select', { searchText: 'TEST ลูกค้า', actions: { close: () => closed++ } });
        this.set('extra', { onAddCustomer: (term) => calls.push(term) });

        await render(hbs`<Order::CustomerAddOption @select={{this.select}} @extra={{this.extra}} />`);
        assert.dom('[data-test-customer-add-new]').hasText('Add a new customer…');

        await click('[data-test-customer-add-new] button');
        assert.strictEqual(closed, 1, 'list closed');
        assert.deepEqual(calls, ['TEST ลูกค้า']);
    });

    test('nothing without a handler', async function (assert) {
        await render(hbs`<Order::CustomerAddOption @select={{this.select}} />`);
        assert.dom('[data-test-customer-add-new]').doesNotExist();
    });
});
