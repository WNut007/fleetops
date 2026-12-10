import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import Service from '@ember/service';

module('Integration | Component | order/details/proof', function (hooks) {
    setupRenderingTest(hooks);

    test('the photo of a typed code stays in the card of that code, whatever came after', async function (assert) {
        const proofs = [
            { uuid: '1', public_id: 'proof_code', remarks: 'typed', data: { method: 'manual_entry' }, created_at: '2026-11-28T10:00:00Z' },
            { uuid: '2', public_id: 'proof_photo', remarks: 'photo', url: 'data:,', data: { manual_entry_for: 'proof_code' }, created_at: '2026-11-28T10:00:00Z' },
            { uuid: '3', public_id: 'proof_a', remarks: 'Verified by Photo', url: 'data:,', created_at: '2026-11-28T11:00:00Z' },
            { uuid: '4', public_id: 'proof_b', remarks: 'Verified by Photo', url: 'data:,', created_at: '2026-11-28T12:00:00Z' },
            { uuid: '5', public_id: 'proof_orphan', remarks: 'photo', url: 'data:,', data: { manual_entry_for: 'proof_gone' }, created_at: '2026-11-28T09:00:00Z' },
        ];
        this.owner.register(
            'service:fetch',
            class extends Service {
                get() {
                    return Promise.resolve(proofs);
                }
            }
        );
        this.order = { id: 'order-1' };

        await render(hbs`<Order::Details::Proof @resource={{this.order}} />`);

        assert.dom('[data-test-proof-card]').exists({ count: 4 });
        assert.dom('[data-test-proof-card]:nth-of-type(3)').includesText('proof_code').includesText('proof_photo');
        assert.dom('[data-test-proof-card]:nth-of-type(4)').includesText('proof_orphan');
    });
});
