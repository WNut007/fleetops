import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, settled } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import Service from '@ember/service';
import store from '@fleetbase/fleetops-engine/utils/dashboard-overview-store';

const PAYLOAD = {
    range: { start: '2026-11-04', end: '2026-12-03' },
    kpis: {
        orders: { value: 1260, previous: 1705 },
        on_time: null,
        exceptions: { value: 3, previous: 0, rate: 0.2, previous_rate: 0 },
        delay_risk: null,
        transit_days: { value: 0.4, previous: 0.2 },
        drivers_online: { value: 1, total: 109 },
    },
    pipeline: [
        { key: 'dispatched', count: 90, share: 9.3 },
        { key: 'started', count: 26, share: 2.7 },
        { key: 'in_transit', count: 32, share: 3.3 },
        { key: 'completed', count: 818, share: 84.7 },
    ],
    exception_types: [
        { type: 'operational', count: 2, previous: 0 },
        { type: 'inspection', count: 1, previous: 0 },
    ],
    exceptions_daily: { '2026-11-23': 0, '2026-11-24': 3 },
    trend: { labels: ['2026-11-23', '2026-11-24'], orders: [52, 31], exception_rate: [null, 9.7], on_time_rate: null },
    delay_risk: null,
    routes_at_risk: null,
    recent_exceptions: [
        { id: 'issue_1', type: 'operational', status: 'pending', title: 'QA brake light', order: null, route: null, created_at: '2026-11-24T06:46:05+00:00' },
    ],
};

class StubFetchService extends Service {
    calls = 0;
    async get() {
        this.calls += 1;
        return PAYLOAD;
    }
}

module('Integration | Component | widget/overview', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        this.owner.register('service:fetch', StubFetchService);
        this.fetch = this.owner.lookup('service:fetch');
        store.data = null;
        store.preset = '30d';
        store.refresh(this.fetch);
    });

    test('the widgets share one request and render real figures', async function (assert) {
        await render(hbs`
            <Widget::Overview::Kpis />
            <Widget::Overview::Pipeline />
            <Widget::Overview::ExceptionTypes />
            <Widget::Overview::RecentExceptions />
        `);
        await settled();

        assert.strictEqual(this.fetch.calls, 1, 'one request for four widgets');
        assert.dom('[data-kpi="orders"] .sc-ov-kpi-value').includesText('1,260');
        assert.dom('[data-kpi="orders"] .sc-ov-delta').hasClass('is-bad', 'fewer orders than before is bad');
        assert.dom('[data-kpi="exceptions"] .sc-ov-kpi-extra').hasText('(0.2%)');
        assert.dom('[data-kpi="drivers-online"] .sc-ov-kpi-extra').hasText('/ 109');
        assert.dom('[data-step="completed"] .sc-ov-pipeline-count').hasText('818');
        assert.dom('.sc-ov-table tbody tr').exists({ count: 3 }, '2 exception types + 1 recent exception');
        assert.dom('.sc-status-pill--pending').exists('open issue uses the pending colour');
    });

    test('figures that need missing data show the empty state, never a number', async function (assert) {
        await render(hbs`
            <Widget::Overview::Kpis />
            <Widget::Overview::DelayRisk />
            <Widget::Overview::RoutesAtRisk />
        `);
        await settled();

        assert.dom('[data-kpi="on-time"] .sc-ov-kpi-value').hasText('–');
        assert.dom('[data-kpi="delay-risk"] .sc-ov-kpi-value').hasText('–');
        assert.dom('.sc-ov-empty').exists({ count: 2 }, 'delay risk + routes at risk');
    });
});
