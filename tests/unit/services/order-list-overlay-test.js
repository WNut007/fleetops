import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import { PAGE_SIZE, DRIVER_JOBS_LIMIT } from '@fleetbase/fleetops-engine/services/order-list-overlay';

// The overlay with its store, fetch and app cache services replaced by stubs (the real app cache
// keeps state across tests)
function overlayWith(owner, store, fetch) {
    const appCache = { get: (key, fallback) => fallback, set: () => {} };
    for (const [name, stub] of Object.entries({ store, fetch, appCache })) {
        owner.unregister(`service:${name}`);
        owner.register(`service:${name}`, stub, { instantiate: false });
    }
    return owner.lookup('service:order-list-overlay');
}

const order = (id, extra = {}) => ({ id, status: 'enroute', ...extra });

// A driver record: `set` like an Ember Data model
const driverRecord = (id) => ({
    id,
    set(key, value) {
        this[key] = value;
    },
});

// A live API: paged live/orders ({orders, meta.total}) and live/orders/counts
function liveApi({ active = [], unassigned = [], byDriver = {}, counts = {} }) {
    const requests = [];
    const pageOf = (rows, page, limit) => ({ orders: rows.slice((page - 1) * limit, page * limit), meta: { total: rows.length, page, limit } });

    return {
        requests,
        get: async (url, params = {}) => {
            requests.push({ url, params });
            if (url === 'fleet-ops/live/orders/counts') return counts;
            const rows = params.active ? active : params.unassigned ? unassigned : (byDriver[params.driver] ?? []);
            return pageOf(rows, params.page, params.limit);
        },
        normalizeModel: (rows) => rows,
    };
}

module('Unit | Service | order-list-overlay', function (hooks) {
    setupTest(hooks);

    test('it exists', function (assert) {
        let service = this.owner.lookup('service:order-list-overlay');
        assert.ok(service);
    });

    test('load requests the first page of each list, the counts and the fleets without job lists', async function (assert) {
        const active = Array.from({ length: 45 }, (_, i) => order(`a${i}`));
        const unassigned = [order('u1', { status: 'created' })];
        const driver = driverRecord('d1');
        const fleetQueries = [];
        const api = liveApi({ active, unassigned, counts: { active: 45, unassigned: 1, drivers: { d1: 7 } } });

        const service = overlayWith(
            this.owner,
            {
                query: async (type, params) => {
                    fleetQueries.push(params);
                    return [{ name: 'Fleet A', drivers: [driver] }];
                },
            },
            api
        );

        await service.load.perform();

        assert.deepEqual(fleetQueries, [{ with: ['serviceArea', 'drivers.currentJob'], without: ['drivers.fleets'], driver_jobs: 'count' }], 'fleets come without job lists');
        assert.deepEqual(
            api.requests.map((r) => [r.url, r.params]),
            [
                ['fleet-ops/live/orders/counts', {}],
                ['fleet-ops/live/orders', { active: 1, page: 1, limit: PAGE_SIZE }],
                ['fleet-ops/live/orders', { unassigned: 1, page: 1, limit: PAGE_SIZE }],
            ],
            'pages are requested, and no list of loaded order ids is sent'
        );
        assert.strictEqual(service.activeOrders.length, PAGE_SIZE);
        assert.deepEqual(service.totals, { activeOrders: 45, unassignedOrders: 1 });
        assert.strictEqual(service.activeOrdersCount, 45, 'the badge shows every active order, not the loaded page');
        assert.deepEqual(service.groupHasMore, { activeOrders: true, unassignedOrders: false });
        assert.strictEqual(driver._panelJobCount, 7, 'a driver row shows its job count');
        assert.deepEqual(driver._panelActiveJobs, [], 'and lists no jobs until it is opened');
        assert.true(service.loaded);
    });

    test('load more appends the next page without duplicates until the total is reached', async function (assert) {
        const active = Array.from({ length: 45 }, (_, i) => order(`a${i}`));
        const service = overlayWith(this.owner, { query: async () => [] }, liveApi({ active, counts: { active: 45 } }));

        await service.load.perform();
        await service.loadMore.perform('activeOrders');

        assert.strictEqual(service.activeOrders.length, 45);
        assert.strictEqual(new Set(service.activeOrders).size, 45);
        assert.strictEqual(service.pages.activeOrders, 2);
        assert.false(service.groupHasMore.activeOrders);

        // An unknown list does nothing
        await service.loadMore.perform('nothing');
        assert.strictEqual(service.activeOrders.length, 45);
    });

    test('opening a driver row loads its jobs once', async function (assert) {
        const driver = driverRecord('d1');
        const jobs = [order('j1'), order('j2')];
        const api = liveApi({ byDriver: { d1: jobs }, counts: { drivers: { d1: 2 } } });
        const service = overlayWith(this.owner, { query: async () => [{ name: 'Fleet A', drivers: [driver] }] }, api);

        await service.load.perform();
        service.toggleDriverJobs(driver, false);
        assert.false(
            api.requests.some((r) => r.params.driver),
            'closing a row loads nothing'
        );

        service.toggleDriverJobs(driver, true);
        await service.loadDriverJobs.last;
        await service.loadDriverJobs.perform(driver);

        const driverRequests = api.requests.filter((r) => r.params.driver);
        assert.deepEqual(
            driverRequests.map((r) => r.params),
            [{ driver: 'd1', page: 1, limit: DRIVER_JOBS_LIMIT }],
            'one request, opening again uses what was loaded'
        );
        assert.deepEqual(driver._panelActiveJobs, jobs);
        assert.strictEqual(driver._panelJobCount, 2);
        assert.true(driver._panelJobsLoaded);
    });

    test('load still shows the other lists when one request fails', async function (assert) {
        const active = [order('a1')];
        const api = liveApi({ active, counts: { active: 1 } });
        const service = overlayWith(
            this.owner,
            {
                query: async () => {
                    throw new Error('fleets failed');
                },
            },
            {
                ...api,
                get: async (url, params) => {
                    if (params?.unassigned) throw new Error('unassigned failed');
                    return api.get(url, params);
                },
            }
        );

        await service.load.perform();

        assert.deepEqual(service.fleets, []);
        assert.deepEqual(service.activeOrders, active);
        assert.deepEqual(service.unassignedOrders, []);
        assert.strictEqual(service.totals.unassignedOrders, 0, 'a failed list falls back to the counts');
        assert.true(service.loaded);
    });

    test('a prefetch started before the page renders is what load uses (no second request)', async function (assert) {
        const api = liveApi({ active: [order('a1')], counts: { active: 1 } });
        let fleetQueries = 0;
        const service = overlayWith(this.owner, { query: async () => (fleetQueries++, []) }, api);

        service.prefetch();
        service.prefetch(); // a second start while the first is fresh is a no-op
        await service.load.perform();

        assert.strictEqual(api.requests.length, 3, 'counts + two pages, once');
        assert.strictEqual(fleetQueries, 1, 'fleets once');
        assert.strictEqual(service.activeOrders.length, 1);

        await service.load.perform();
        assert.strictEqual(api.requests.length, 6, 'a later load fetches again (the prefetch is used once)');
    });
});
