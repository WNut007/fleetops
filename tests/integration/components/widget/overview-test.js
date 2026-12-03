import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click, fillIn } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import Service from '@ember/service';
import store from '@fleetbase/fleetops-engine/utils/dashboard-overview-store';

const PAYLOAD = {
    range: { start: '2026-11-04', end: '2026-12-03' },
    fleets: [
        { id: 'fleet-a', name: 'ทีม คลองหลวง 001', vehicles: 1, drivers: 1, plate: '2ยร 9939' },
        { id: 'fleet-a2', name: 'ทีม คลองหลวง 001', vehicles: 1, drivers: 1, plate: '1ฟธ 3450' },
        { id: 'fleet-b', name: 'ทีม บางนา 002', vehicles: 3, drivers: 2, plate: '3ลช 9391' },
    ],
    fleet: null,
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
    recent_exceptions: [{ id: 'issue_1', type: 'operational', status: 'pending', title: 'QA brake light', order: null, route: null, created_at: '2026-11-24T06:46:05+00:00' }],
};

class StubFetchService extends Service {
    calls = 0;
    lastParams = null;
    async get(url, params) {
        this.calls += 1;
        this.lastParams = params;
        return PAYLOAD;
    }
}

/** The header renders <Dashboard::Actions>, which reads the host dashboard service. */
class StubDashboardService extends Service {
    currentDashboard = { id: 'dashboard', name: 'Default Dashboard', user_uuid: 'system' };
    dashboards = [this.currentDashboard];
    isEditingDashboard = false;
}

module('Integration | Component | widget/overview', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        this.owner.register('service:fetch', StubFetchService);
        this.owner.register('service:dashboard', StubDashboardService);
        this.fetch = this.owner.lookup('service:fetch');
        store.data = null;
        store.preset = '30d';
        store.fleet = null;
        store.refresh(this.fetch);
    });

    test('the widgets share one request and render real figures', async function (assert) {
        await render(hbs`
            <Widget::Overview::Kpis />
            <Widget::Overview::Pipeline />
            <Widget::Overview::ExceptionTypes />
            <Widget::Overview::RecentExceptions />
        `);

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

        assert.dom('[data-kpi="on-time"] .sc-ov-kpi-value').hasText('–');
        assert.dom('[data-kpi="delay-risk"] .sc-ov-kpi-value').hasText('–');
        assert.dom('.sc-ov-empty').exists({ count: 2 }, 'delay risk + routes at risk');
    });

    test('the fleet picker searches the fleets and filters the whole dashboard', async function (assert) {
        await render(hbs`<Widget::Overview::Header />`);

        assert.dom('.sc-ov-logo').exists('brand tile');
        assert.dom('.sc-ov-dashboard-actions .ember-basic-dropdown-trigger').exists({ count: 2 }, 'dashboard switcher and ⋯ menu in the header');

        assert.dom('.sc-ov-fleet').doesNotHaveClass('is-active', 'all fleets by default');
        await click('.sc-ov-fleet');
        assert.dom('.sc-ov-fleet-menu .sc-ov-menu-item').exists({ count: 4 }, 'all fleets + 3 fleets');
        const metas = [...document.querySelectorAll('.sc-ov-fleet-meta')].map((el) => el.textContent.trim());
        assert.ok(metas[0].startsWith('2ยร 9939 · '), 'a repeated name shows its plate first');
        assert.notOk(metas[2].includes('3ลช 9391'), 'a unique name does not');
        assert.strictEqual(metas[2].split(' · ').length, 2, 'vehicle and driver counts');

        await fillIn('.sc-ov-menu-search input', 'บางนา');
        assert.dom('.sc-ov-fleet-menu .sc-ov-menu-item').exists({ count: 1 }, 'search narrows the list');

        await click('.sc-ov-fleet-menu .sc-ov-menu-item');

        assert.strictEqual(this.fetch.lastParams.fleet, 'fleet-b', 'the request carries the fleet');
        assert.dom('.sc-ov-fleet').hasClass('is-active');
        assert.dom('.sc-ov-fleet-name').hasText('ทีม บางนา 002');
    });

    test('the footer shows the time zone and when the figures were computed', async function (assert) {
        PAYLOAD.range.timezone = 'Asia/Bangkok';
        PAYLOAD.range.utc_offset = '+07:00';
        PAYLOAD.generated_at = '2026-12-03T09:30:06+00:00';
        await render(hbs`<Widget::Overview::Footer />`);

        assert.dom('.sc-ov-footer-zone').includesText('UTC+7');
        assert.dom('.sc-ov-footer-updated').includesText('16:30', 'server time shown in the company time zone');
        assert.dom('.sc-ov-footer-refresh').exists();
    });
});
