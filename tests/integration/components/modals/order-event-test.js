import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

/** 9b-2 Scheduler modal: ยกเลิกกำหนดเวลา is a red ghost button at the footer left and asks before removing the schedule. */
module('Integration | Component | modals/order-event', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        this.calls = [];
        this.order = { id: 'order_1', public_id: 'order_1', scheduled_at: new Date('2026-12-08T09:00:00Z'), status: 'created' };
        this.options = {
            title: 'Schedule order_1',
            order: this.order,
            hideFooterActions: true,
            modalFooterClass: 'hidden',
            reschedule: () => {},
            unschedule: async () => this.calls.push('unschedule'),
        };
    });

    test('unschedule confirms inline first; keep cancels, confirm runs it', async function (assert) {
        await render(hbs`<Modals::OrderEvent @modalIsOpened={{true}} @options={{this.options}} />`);

        assert.dom('[data-test-unschedule]').exists('the ghost button is there for a scheduled order');
        assert.dom('.sc-order-event-footer-left .btn-danger').doesNotExist('no solid red button before asking');

        await click('[data-test-unschedule]');
        assert.dom('.sc-order-event-confirm-text').exists('asks first');
        assert.deepEqual(this.calls, [], 'nothing removed yet');

        const keep = [...this.element.querySelectorAll('.sc-order-event-footer-left button')].at(-1);
        await click(keep);
        assert.dom('.sc-order-event-confirm-text').doesNotExist('keep = back to the ghost button');
        assert.deepEqual(this.calls, []);

        await click('[data-test-unschedule]');
        await click('.sc-order-event-footer-left .btn-danger');
        assert.deepEqual(this.calls, ['unschedule'], 'confirm removes the schedule');
    });

    test('an order without a schedule has no unschedule button', async function (assert) {
        this.order.scheduled_at = null;
        await render(hbs`<Modals::OrderEvent @modalIsOpened={{true}} @options={{this.options}} />`);

        assert.dom('[data-test-unschedule]').doesNotExist();
    });
});
