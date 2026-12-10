import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

module('Integration | Component | cell/last-seen', function (hooks) {
    setupRenderingTest(hooks);

    test('it shows the age of the last position in the user language, a dash without one', async function (assert) {
        this.row = { last_seen_at: new Date(Date.now() - 5 * 60000), updated_at: new Date() };
        await render(hbs`<Cell::LastSeen @row={{this.row}} />`);
        assert.dom('span').hasText('5 min ago');

        this.set('row', {});
        assert.dom('span').hasText('—');
    });
});
