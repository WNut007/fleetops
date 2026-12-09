import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, findAll } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { setComponentTemplate } from '@ember/component';
import templateOnly from '@ember/component/template-only';

module('Integration | Component | entity/form', function (hooks) {
    setupRenderingTest(hooks);

    test('money fields: company currency (฿), blank with a placeholder, no currency pill', async function (assert) {
        // custom fields load the company by id, which a test app does not have
        this.owner.register('component:custom-field/yield', setComponentTemplate(hbs``, templateOnly()));
        const currentUser = this.owner.lookup('service:current-user');
        currentUser.company = { currency: 'THB' };
        this.set('entity', this.owner.lookup('service:store').createRecord('entity', { name: 'TEST' }));

        await render(hbs`<Entity::Form @resource={{this.entity}} />`);

        const inputs = findAll('[data-test-entity-money]');
        assert.strictEqual(inputs.length, 3, 'ราคา, ราคาขาย, มูลค่าที่สำแดง');
        for (const input of inputs) {
            assert.strictEqual(input.value, '', `${input.dataset.testEntityMoney}: empty, not "$0.00"`);
            assert.strictEqual(input.getAttribute('placeholder'), '0.00');
        }
        assert.dom('.ui-money-input .rounded-l-md').doesNotExist('no currency selector box in the prefix');
        assert.notOk(this.element.textContent.includes('$'), 'no dollar sign anywhere');
    });
});
