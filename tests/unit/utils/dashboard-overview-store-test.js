import { module, test } from 'qunit';
import { DashboardOverviewStore, presetRange, isoDay, DEFAULT_PRESET } from '@fleetbase/fleetops-engine/utils/dashboard-overview-store';

const day = (iso) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d, 15, 30);
};
const range = (preset, today) => presetRange(preset, day(today)).map(isoDay);

class StubFetch {
    calls = [];
    pending = [];
    get(url, params) {
        this.calls.push({ url, params });
        return new Promise((resolve) => this.pending.push(resolve));
    }
    resolveAll(value) {
        this.pending.splice(0).forEach((resolve) => resolve(value));
    }
}

module('Unit | Utility | dashboard-overview-store', function () {
    test('presets are whole local days ending today', function (assert) {
        assert.deepEqual(range('7d', '2026-12-03'), ['2026-11-27', '2026-12-03']);
        assert.deepEqual(range('30d', '2026-12-03'), ['2026-11-04', '2026-12-03']);
        assert.deepEqual(range('90d', '2026-12-03'), ['2026-09-05', '2026-12-03']);
        assert.deepEqual(range('this-month', '2026-12-03'), ['2026-12-01', '2026-12-03']);
        assert.deepEqual(range('last-month', '2026-12-03'), ['2026-11-01', '2026-11-30']);
        assert.deepEqual(range('last-month', '2026-01-15'), ['2025-12-01', '2025-12-31'], 'crosses the year');
        assert.deepEqual(range('nonsense', '2026-12-03'), range('30d', '2026-12-03'), 'unknown preset = 30 days');
    });

    test('concurrent loads for the same range share one request', async function (assert) {
        const store = new DashboardOverviewStore();
        const fetch = new StubFetch();

        const a = store.load(fetch);
        const b = store.load(fetch);
        assert.strictEqual(fetch.calls.length, 1, 'one request for two widgets');
        assert.strictEqual(fetch.calls[0].url, 'fleet-ops/analytics/dashboard-overview');
        assert.deepEqual(Object.keys(fetch.calls[0].params), ['start', 'end']);
        assert.true(store.isLoading);

        fetch.resolveAll({ kpis: {} });
        await Promise.all([a, b]);
        assert.deepEqual(store.data, { kpis: {} });
        assert.false(store.isLoading);
        assert.strictEqual(store.version, 1, 'version bumped once (charts re-key on it)');

        store.load(fetch);
        assert.strictEqual(fetch.calls.length, 1, 'loaded data is reused');
    });

    test('refresh bypasses the server cache; a new preset loads again', async function (assert) {
        const store = new DashboardOverviewStore();
        const fetch = new StubFetch();

        store.load(fetch);
        fetch.resolveAll({ n: 1 });
        await Promise.resolve();

        store.refresh(fetch);
        assert.strictEqual(fetch.calls.length, 2);
        assert.strictEqual(fetch.calls[1].params.refresh, 1, 'refresh=1 sent');

        store.setPreset(fetch, '7d');
        assert.strictEqual(store.preset, '7d');
        assert.strictEqual(fetch.calls.length, 3, 'new range, new request');

        store.setPreset(fetch, 'bogus');
        assert.strictEqual(store.preset, DEFAULT_PRESET, 'unknown preset falls back');
    });

    test('a stale response does not overwrite the newer range', async function (assert) {
        const store = new DashboardOverviewStore();
        const fetch = new StubFetch();

        store.load(fetch);
        const [first] = fetch.pending;
        store.setPreset(fetch, '7d');
        const second = fetch.pending[1];

        second({ range: '7d' });
        await Promise.resolve();
        first({ range: '30d' });
        await new Promise((r) => setTimeout(r, 0));

        assert.deepEqual(store.data, { range: '7d' });
    });

    test('a fleet is sent with the range and is part of the request key', function (assert) {
        const store = new DashboardOverviewStore();
        const fetch = new StubFetch();

        store.load(fetch);
        assert.notOk('fleet' in fetch.calls[0].params, 'no fleet param for all fleets');

        store.setFleet(fetch, 'fleet-uuid-1');
        assert.strictEqual(fetch.calls.length, 2, 'new fleet, new request');
        assert.strictEqual(fetch.calls[1].params.fleet, 'fleet-uuid-1');

        store.load(fetch);
        assert.strictEqual(fetch.calls.length, 2, 'same fleet and range: no new request');

        store.setFleet(fetch, null);
        assert.strictEqual(store.fleet, null);
        assert.strictEqual(fetch.calls.length, 3, 'back to all fleets');
        assert.notOk('fleet' in fetch.calls[2].params);
    });
});
