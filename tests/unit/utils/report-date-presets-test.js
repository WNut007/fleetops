import reportDateRange, { formatReportRange, DATE_PRESETS } from '@fleetbase/fleetops-engine/utils/report-date-presets';
import { module, test } from 'qunit';

module('Unit | Utility | report-date-presets', function () {
    const now = new Date(2026, 11, 9, 13, 0);

    test('presets are whole local days', function (assert) {
        assert.deepEqual(DATE_PRESETS, ['today', 'yesterday', 'last_7_days', 'this_month', 'last_month', 'custom']);
        assert.deepEqual(reportDateRange('today', now), { from: '2026-12-09', to: '2026-12-09' });
        assert.deepEqual(reportDateRange('yesterday', now), { from: '2026-12-08', to: '2026-12-08' });
        assert.deepEqual(reportDateRange('last_7_days', now), { from: '2026-12-03', to: '2026-12-09' });
        assert.deepEqual(reportDateRange('this_month', now), { from: '2026-12-01', to: '2026-12-09' });
        assert.deepEqual(reportDateRange('last_month', new Date(2026, 0, 15)), { from: '2025-12-01', to: '2025-12-31' });
        assert.strictEqual(reportDateRange('custom', now), null);
    });

    test('ranges read in the shared Thai date format', function (assert) {
        assert.strictEqual(formatReportRange('2026-12-01', '2026-12-09', 'th-th'), '1 ธ.ค. 2026 – 9 ธ.ค. 2026');
        assert.strictEqual(formatReportRange('2026-12-09', '2026-12-09', 'th-th'), '9 ธ.ค. 2026');
    });
});
