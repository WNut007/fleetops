import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import Service from '@ember/service';
import { click, render } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { helper } from '@ember/component/helper';

/** Round 2 J.45: "สร้างออเดอร์ใหม่" split button. */
module('Integration | Component | order/new-order-button', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        const transitions = (this.transitions = []);
        this.owner.register(
            'service:host-router',
            class extends Service {
                transitionTo(name) {
                    transitions.push(name);
                }
            }
        );
        this.owner.register(
            'service:current-user',
            class extends Service {
                id = 'user_test_split';
                permissions = [{ name: 'fleet-ops create order' }];
            }
        );
        this.owner.register(
            'helper:cannot-write',
            helper(() => false)
        );
        window.localStorage.removeItem('fleetops:order-form:user_test_split');
    });

    hooks.afterEach(function () {
        window.localStorage.removeItem('fleetops:order-form:user_test_split');
    });

    test('the main part opens the last used form (ฟอร์มด่วน first); the caret switches and remembers', async function (assert) {
        await render(hbs`<Order::NewOrderButton />`);
        await click('[data-test-new-order-main] button, button[data-test-new-order-main]');
        assert.deepEqual(this.transitions, ['console.fleet-ops.operations.orders.index.new'], 'default ฟอร์มด่วน');

        await click('[data-test-new-order-caret] button, button[data-test-new-order-caret], .sc-split-caret');
        await click('[data-test-new-order-form="full"]');
        assert.strictEqual(this.transitions.at(-1), 'console.fleet-ops.operations.order-entry');

        await click('[data-test-new-order-main] button, button[data-test-new-order-main]');
        assert.strictEqual(this.transitions.at(-1), 'console.fleet-ops.operations.order-entry', 'remembered');

        await click('.sc-split-caret');
        await click('[data-test-new-order-form="import"]');
        assert.strictEqual(this.transitions.at(-1), 'console.fleet-ops.operations.order-import');
        await click('[data-test-new-order-main] button, button[data-test-new-order-main]');
        assert.strictEqual(this.transitions.at(-1), 'console.fleet-ops.operations.order-entry', 'import is not a form to remember');
    });
});
