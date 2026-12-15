import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import { PAGE_SIZE, DRIVER_JOBS_LIMIT, ORDER_FILTERS } from '@fleetbase/fleetops-engine/services/order-list-overlay';

// The overlay with its store, fetch, app cache and host router replaced by stubs (the real app cache keeps state
// across tests). The host router's current route carries ?orderFilter= and records the transitions.
function overlayWith(owner, store, fetch, { urlFilter = null } = {}) {
    const appCache = { get: (key, fallback) => fallback, set: () => {} };
    const hostRouter = {
        transitions: [],
        currentRouteName: 'console.fleet-ops.operations.orders.index',
        currentRoute: { queryParams: urlFilter ? { orderFilter: urlFilter } : {}, parent: null },
        transitionTo(options) {
            this.transitions.push(options);
        },
    };
    for (const [name, stub] of Object.entries({ store, fetch, appCache, hostRouter })) {
        owner.unregister(`service:${name}`);
        owner.register(`service:${name}`, stub, { instantiate: false });
    }
    const service = owner.lookup('service:order-list-overlay');
    return { service, hostRouter };
}

const order = (id, extra = {}) => ({ id, public_id: id, status: 'enroute', ...extra });

// A driver record: `set` like an Ember Data model
const driverRecord = (id) => ({
    id,
    set(key, value) {
        this[key] = value;
    },
});

// A live API: paged live/orders ({orders, meta}) per filter, and live/orders/counts
function liveApi({ byFilter = {}, byDriver = {}, counts = {}, staleAfter = 300 }) {
    const requests = [];
    const pageOf = (rows, page, limit) => ({
        orders: rows.slice((page - 1) * limit, page * limit),
        meta: { total: rows.length, page, limit, stale_after_seconds: staleAfter },
    });

    return {
        requests,
        get: async (url, params = {}) => {
            requests.push({ url, params });
            if (url === 'fleet-ops/live/orders/counts') return counts;
            const rows = params.driver ? (byDriver[params.driver] ?? []) : (byFilter[params.filter ?? 'all'] ?? []);
            const matching = params.query ? rows.filter((row) => row.id.startsWith(params.query)) : rows;
            return pageOf(matching, params.page, params.limit);
        },
        normalizeModel: (rows) => rows,
    };
}

const COUNTS = { active: 40, unassigned: 5, filters: { all: 45, assigned: 40, unassigned: 5, gps_stale: 3 }, drivers: { d1: 7 } };
const many = (prefix, n) => Array.from({ length: n }, (_, i) => order(`${prefix}${i}`));

module('Unit | Service | order-list-overlay', function (hooks) {
    setupTest(hooks);

    test('the filter pills, in order', function (assert) {
        assert.deepEqual(ORDER_FILTERS, ['all', 'assigned', 'unassigned', 'gps_stale']);
    });

    test('load: counts, ONE page of the URL filter and the fleets without job lists', async function (assert) {
        const driver = driverRecord('d1');
        const fleetQueries = [];
        const api = liveApi({ byFilter: { all: many('a', 45) }, counts: COUNTS, staleAfter: 600 });
        const { service } = overlayWith(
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

        assert.deepEqual(fleetQueries, [{ with: ['serviceArea', 'drivers.currentJob'], without: ['drivers.fleets'], driver_jobs: 'count' }]);
        assert.deepEqual(
            api.requests.map((r) => [r.url, r.params]),
            [
                ['fleet-ops/live/orders/counts', {}],
                ['fleet-ops/live/orders', { page: 1, limit: PAGE_SIZE }],
            ],
            'one page request (was one per list); "all" sends no filter param'
        );
        assert.strictEqual(service.filter, 'all');
        assert.strictEqual(service.orders.length, PAGE_SIZE);
        assert.strictEqual(service.total, 45);
        assert.true(service.hasMore);
        assert.deepEqual(service.filterCounts, { all: 45, assigned: 40, unassigned: 5, gps_stale: 3 });
        assert.strictEqual(service.activeOrdersCount, 40, 'the map badge keeps the active count');
        assert.strictEqual(service.staleAfterSeconds, 600, 'the GPS chip uses the server threshold');
        assert.strictEqual(driver._panelJobCount, 7);
        assert.deepEqual(driver._panelActiveJobs, []);
        assert.true(service.loaded);
    });

    test('a filter in the URL is loaded first', async function (assert) {
        const api = liveApi({ byFilter: { gps_stale: many('g', 3) }, counts: COUNTS });
        const { service } = overlayWith(this.owner, { query: async () => [] }, api, { urlFilter: 'gps_stale' });

        await service.load.perform();

        assert.strictEqual(service.filter, 'gps_stale');
        assert.deepEqual(api.requests[1].params, { filter: 'gps_stale', page: 1, limit: PAGE_SIZE });
        assert.strictEqual(service.total, 3);
    });

    test('a pill reloads the list server-side with its filter, refreshes the counts and writes the URL', async function (assert) {
        const api = liveApi({ byFilter: { all: many('a', 45), unassigned: many('u', 5), assigned: many('d', 40) }, counts: COUNTS });
        const { service, hostRouter } = overlayWith(this.owner, { query: async () => [] }, api);
        await service.load.perform();
        service.toggleExpanded(service.orders[0]);
        api.requests.length = 0;

        await service.setFilter('unassigned');

        assert.deepEqual(
            api.requests.map((r) => [r.url, r.params]),
            [
                ['fleet-ops/live/orders/counts', {}],
                ['fleet-ops/live/orders', { filter: 'unassigned', page: 1, limit: PAGE_SIZE }],
            ]
        );
        assert.strictEqual(service.filter, 'unassigned');
        assert.strictEqual(service.orders.length, 5);
        assert.strictEqual(service.total, 5);
        assert.false(service.hasMore);
        assert.strictEqual(service.expandedOrderId, null, 'a new list starts collapsed');
        assert.deepEqual(hostRouter.transitions.at(-1), { queryParams: { orderFilter: 'unassigned' } });

        await service.setFilter('all');
        assert.deepEqual(hostRouter.transitions.at(-1), { queryParams: { orderFilter: null } }, '"all" clears the URL param');

        await service.setFilter('nonsense');
        assert.strictEqual(service.filter, 'all', 'an unknown filter falls back to all');
    });

    test('load more appends the next page of the same filter without duplicates', async function (assert) {
        const api = liveApi({ byFilter: { assigned: many('d', 40) }, counts: COUNTS });
        const { service } = overlayWith(this.owner, { query: async () => [] }, api, { urlFilter: 'assigned' });

        await service.load.perform();
        await service.loadMore.perform();

        assert.deepEqual(api.requests.at(-1).params, { filter: 'assigned', page: 2, limit: PAGE_SIZE });
        assert.strictEqual(service.orders.length, 40);
        assert.strictEqual(new Set(service.orders).size, 40);
        assert.strictEqual(service.page, 2);
        assert.false(service.hasMore);
    });

    test('search is server-side, with the selected filter', async function (assert) {
        const api = liveApi({ byFilter: { all: [order('DSV1'), order('DSV2'), order('ABC3')] }, counts: COUNTS });
        const { service } = overlayWith(this.owner, { query: async () => [] }, api);
        await service.load.perform();

        await service.searchTask.perform('  DSV ');

        assert.ok(
            api.requests.some((r) => r.params.query === 'DSV' && r.params.page === 1 && r.params.limit === PAGE_SIZE),
            'the list is asked for with the trimmed search'
        );
        assert.deepEqual(
            service.orders.map((o) => o.id),
            ['DSV1', 'DSV2']
        );
    });

    test('the counts follow the pressed pill at once, and the search', async function (assert) {
        const api = liveApi({ byFilter: { all: [order('DSV1'), order('DSV2'), order('ABC3')], unassigned: [order('DSV2')] }, counts: COUNTS });
        const { service } = overlayWith(this.owner, { query: async () => [] }, api);
        await service.load.perform();
        assert.strictEqual(service.filterCounts.all, 45);

        const pressed = service.setFilter('unassigned');
        assert.strictEqual(service.total, 5, 'the count of the pill, before its list arrives');
        await pressed;

        await service.searchTask.perform('DSV');
        assert.deepEqual(service.filterCounts, { all: 2, assigned: 0, unassigned: 1, gps_stale: 0 }, 'every pill counts the search');
        assert.strictEqual(service.total, 1);

        await service.searchTask.perform('');
        assert.strictEqual(service.filterCounts.all, 45, 'back to every order without a search');
    });

    test('one card expanded at a time', function (assert) {
        const { service } = overlayWith(this.owner, { query: async () => [] }, liveApi({}));
        const a = order('a');
        const b = order('b');

        service.toggleExpanded(a);
        assert.strictEqual(service.expandedOrderId, 'a');
        service.toggleExpanded(b);
        assert.strictEqual(service.expandedOrderId, 'b', 'expanding another collapses the first');
        service.toggleExpanded(b);
        assert.strictEqual(service.expandedOrderId, null, 'expanding it again collapses it');
    });

    test('selection: toggle, isSelected, clear', function (assert) {
        const { service } = overlayWith(this.owner, { query: async () => [] }, liveApi({}));
        const a = order('a');
        const b = order('b');

        service.toggleSelectOrder(a);
        service.toggleSelectOrder(b);
        assert.true(service.isSelected(a));
        assert.strictEqual(service.selectedOrders.length, 2);
        service.toggleSelectOrder(a);
        assert.false(service.isSelected(a));
        service.clearSelection();
        assert.false(service.hasSelection);
    });

    test('opening a driver row loads its jobs once', async function (assert) {
        const driver = driverRecord('d1');
        const jobs = [order('j1'), order('j2')];
        const api = liveApi({ byDriver: { d1: jobs }, counts: { drivers: { d1: 2 } } });
        const { service } = overlayWith(this.owner, { query: async () => [{ name: 'Fleet A', drivers: [driver] }] }, api);

        await service.load.perform();
        service.toggleDriverJobs(driver, false);
        assert.false(api.requests.some((r) => r.params.driver));

        service.toggleDriverJobs(driver, true);
        await service.loadDriverJobs.last;
        await service.loadDriverJobs.perform(driver);

        assert.deepEqual(
            api.requests.filter((r) => r.params.driver).map((r) => r.params),
            [{ driver: 'd1', page: 1, limit: DRIVER_JOBS_LIMIT }]
        );
        assert.deepEqual(driver._panelActiveJobs, jobs);
        assert.true(driver._panelJobsLoaded);
    });

    test('load still shows the list when the fleets or counts fail', async function (assert) {
        const api = liveApi({ byFilter: { all: [order('a1')] } });
        const { service } = overlayWith(
            this.owner,
            {
                query: async () => {
                    throw new Error('fleets failed');
                },
            },
            {
                ...api,
                get: async (url, params) => {
                    if (url.endsWith('/counts')) throw new Error('counts failed');
                    return api.get(url, params);
                },
            }
        );

        await service.load.perform();

        assert.deepEqual(service.fleets, []);
        assert.strictEqual(service.orders.length, 1);
        assert.strictEqual(service.total, 1);
        assert.deepEqual(service.filterCounts, { all: 0, assigned: 0, unassigned: 0, gps_stale: 0 });
        assert.true(service.loaded);
    });

    test('a prefetch started before the page renders is what load uses (no second request)', async function (assert) {
        const api = liveApi({ byFilter: { all: [order('a1')] }, counts: COUNTS });
        let fleetQueries = 0;
        const { service } = overlayWith(this.owner, { query: async () => (fleetQueries++, []) }, api);

        service.prefetch();
        service.prefetch();
        await service.load.perform();

        assert.strictEqual(api.requests.length, 2, 'counts + one page, once');
        assert.strictEqual(fleetQueries, 1);

        await service.load.perform();
        assert.strictEqual(api.requests.length, 4, 'a later load fetches again');
    });
});
