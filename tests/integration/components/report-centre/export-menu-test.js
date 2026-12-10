import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

module('Integration | Component | report-centre/export-menu', function (hooks) {
    setupRenderingTest(hooks);

    test('Excel / PDF / CSV export every row; scheduled email is disabled', async function (assert) {
        this.setProperties({ chosen: null, onExport: (format) => this.set('chosen', format) });
        await render(hbs`<ReportCentre::ExportMenu @total={{214}} @ready={{true}} @pdfMaxRows={{5000}} @onExport={{this.onExport}} />`);

        await click('[data-test-report-export]');
        assert.dom('[data-test-report-export-format]').exists({ count: 3 });
        assert.dom('[data-test-report-export-email]').isDisabled();

        await click('[data-test-report-export-format="xlsx"]');
        assert.strictEqual(this.chosen, 'xlsx');
    });

    test('PDF is disabled over its row limit', async function (assert) {
        await render(hbs`<ReportCentre::ExportMenu @total={{6000}} @ready={{true}} @pdfMaxRows={{5000}} />`);
        await click('[data-test-report-export]');
        assert.dom('[data-test-report-export-format="pdf"]').isDisabled();
        assert.dom('[data-test-report-export-format="xlsx"]').isNotDisabled();
    });
});
