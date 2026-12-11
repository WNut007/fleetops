import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

module('Integration | Component | report-centre/results-table', function (hooks) {
    setupRenderingTest(hooks);

    const columns = [
        { key: 'tracking_number', label: 'เลขติดตามพัสดุ', type: 'text', numeric: false, sortable: true },
        { key: 'distance', label: 'ระยะทาง (กม.)', type: 'distance', numeric: true, sortable: true },
        { key: 'status', label: 'สถานะ', type: 'status', numeric: false, sortable: false },
    ];
    const row = (id, group, distance) => ({
        id,
        group,
        values: { tracking_number: id, distance, status: 'completed' },
        display: { tracking_number: id, distance: String(distance / 1000), status: 'เสร็จสิ้น' },
    });

    test('group headers, subtotals, status tags and the totals row', async function (assert) {
        this.setProperties({
            columns,
            rows: [row('DSV1', '2026-12-08', 48200), row('DSV2', '2026-12-08', 112600), row('DSV3', '2026-12-09', 61800)],
            groups: [
                { value: '2026-12-08', label: '8 ธ.ค. 2026', count: 2, totals: { display: { distance: '160.8' } } },
                { value: '2026-12-09', label: '9 ธ.ค. 2026', count: 1, totals: { display: { distance: '61.8' } } },
            ],
            totals: { count: 3, display: { distance: '222.6' } },
            sort: { column: 'distance', direction: 'desc' },
            sorted: null,
            onSort: (column) => this.set('sorted', column.key),
        });

        await render(
            hbs`<ReportCentre::ResultsTable @columns={{this.columns}} @rows={{this.rows}} @groups={{this.groups}} @totals={{this.totals}} @grouping="date" @sort={{this.sort}} @onSort={{this.onSort}} />`
        );

        assert.dom('[data-test-report-group]').exists({ count: 2 });
        assert.dom('[data-test-report-subtotal]').exists({ count: 2 });
        assert.dom('[data-test-report-subtotal] td.is-numeric').hasText('160.8');
        assert.dom('.report-row').exists({ count: 3 });
        assert.dom('.report-row .status-badge').exists({ count: 3 });
        assert.dom('[data-test-report-total] td.is-numeric').hasText('222.6');
        assert.dom('th[aria-sort="descending"]').exists();

        await click('[data-test-report-sort="tracking_number"]');
        assert.strictEqual(this.sorted, 'tracking_number');
    });

    test('an empty range says so', async function (assert) {
        this.setProperties({ columns, onSort: () => {} });
        await render(hbs`<ReportCentre::ResultsTable @columns={{this.columns}} @rows={{(array)}} @groups={{(array)}} @totals={{null}} @onSort={{this.onSort}} />`);
        assert.dom('.report-empty-row').exists();
        assert.dom('[data-test-report-total]').doesNotExist();
    });
});
