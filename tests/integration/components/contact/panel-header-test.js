import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

module('Integration | Component | contact/panel-header', function (hooks) {
    setupRenderingTest(hooks);

    test('it renders the shared drawer header', async function (assert) {
        this.set('resource', { name: 'บริษัท ทดสอบ จำกัด', phone: '+66811110000' });

        await render(hbs`<Contact::PanelHeader @resource={{this.resource}} />`);

        assert.dom('[data-test-drawer-header]').exists('part 9a.4: one shared header');
        assert.dom('[data-test-drawer-header-title]').hasText('บริษัท ทดสอบ จำกัด');
    });

    test('it renders without a resource', async function (assert) {
        await render(hbs`<Contact::PanelHeader />`);

        assert.dom('[data-test-drawer-header-title]').hasText('—');
    });
});
