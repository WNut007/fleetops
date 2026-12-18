import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { blur, click, fillIn, render } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

module('Integration | Component | order/form/installation', function (hooks) {
    setupRenderingTest(hooks);

    test('the switch opens the fields, says the order type changes, and forgets them when off', async function (assert) {
        this.order = { order_config: { flow: { a: { code: 'completed' } } }, payload: { dropoff: {}, entities: [{ name: 'TV' }] } };

        await render(hbs`<Order::Form::Installation @order={{this.order}} @index={{1}} />`);
        assert.dom('[data-test-installation-type]').doesNotExist();

        await click('[data-test-installation-switch]');
        assert.dom('[data-test-installation-type]').exists();
        assert.dom('[data-test-installation-hint]').exists();
        assert.dom('.sc-install-chip[aria-pressed="true"]').hasText('TV');

        await fillIn('[data-test-crew-name]', ' Somchai ');
        await blur('[data-test-crew-name]');
        assert.dom('[data-test-crew-row]').exists({ count: 1 }).includesText('Somchai');
        assert.deepEqual(this.order.dropoff_installation.crew, [{ name: 'Somchai', role: 'technician' }]);

        await click('[data-test-installation-switch]');
        assert.strictEqual(this.order.dropoff_installation, null);
    });

    test('no hint when the order type already installs', async function (assert) {
        this.order = { order_config: { flow: { a: { code: 'installing' } } }, payload: {} };
        this.waypoint = { place: {} };

        await render(hbs`<Order::Form::Installation @order={{this.order}} @waypoint={{this.waypoint}} @index={{1}} />`);
        await click('[data-test-installation-switch]');

        assert.dom('[data-test-installation-hint]').doesNotExist();
        assert.ok(this.waypoint.installation);
    });
});
