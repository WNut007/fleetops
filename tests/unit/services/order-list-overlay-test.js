import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';

// The overlay with its store and fetch services replaced by stubs
function overlayWith(owner, store, fetch) {
    owner.unregister('service:store');
    owner.unregister('service:fetch');
    owner.register('service:store', store, { instantiate: false });
    owner.register('service:fetch', fetch, { instantiate: false });
    return owner.lookup('service:order-list-overlay');
}

module('Unit | Service | order-list-overlay', function (hooks) {
    setupTest(hooks);

    // TODO: Replace this with your real tests.
    test('it exists', function (assert) {
        let service = this.owner.lookup('service:order-list-overlay');
        assert.ok(service);
    });

    test('activeOrdersCount reflects loaded active orders', function (assert) {
        let service = this.owner.lookup('service:order-list-overlay');

        service.activeOrders = [{ public_id: 'order_1' }, { public_id: 'order_2' }];

        assert.strictEqual(service.activeOrdersCount, 2);
    });

    test('load sends no list of loaded order ids and lists each order once', async function (assert) {
        // Orders already in the store; the server returns some of them again
        const enroute = { id: 'o1', status: 'enroute', driver_assigned: { id: 'd1' }, driver_assigned_uuid: 'd1' };
        const created = { id: 'o2', status: 'created', driver_assigned: null, driver_assigned_uuid: null };
        const fresh = { id: 'o3', status: 'started', driver_assigned: { id: 'd1' }, driver_assigned_uuid: 'd1' };
        const inStore = [enroute, created, fresh];

        const driver = {
            id: 'd1',
            activeJobs: [enroute, fresh],
            set(key, value) {
                this[key] = value;
            },
        };
        const requests = [];

        const service = overlayWith(
            this.owner,
            {
                peekAll: () => inStore,
                query: async (type, params) => {
                    requests.push(params);
                    return [{ name: 'Fleet A', drivers: [driver] }];
                },
            },
            {
                get: async (url, params) => {
                    requests.push(params);
                    return params.active ? [enroute, fresh] : [created];
                },
            }
        );

        await service.load.perform();

        assert.deepEqual(
            requests,
            [{ with: ['serviceArea', 'drivers.jobs', 'drivers.currentJob'], without: ['drivers.fleets'] }, { unassigned: 1 }, { active: 1 }],
            'no exclude / excludeDriver lists are sent'
        );
        assert.deepEqual(service.activeOrders, [enroute, fresh], 'server rows and store rows merged without duplicates');
        assert.deepEqual(service.unassignedOrders, [created]);
        assert.deepEqual(driver._panelActiveJobs, [enroute, fresh], "a driver's jobs are listed once");
        assert.true(service.loaded);
    });

    test('load still shows the other lists when one request fails', async function (assert) {
        const order = { id: 'o1', status: 'enroute', driver_assigned: { id: 'd1' }, driver_assigned_uuid: 'd1' };

        const service = overlayWith(
            this.owner,
            {
                peekAll: () => [order],
                query: async () => {
                    throw new Error('fleets failed');
                },
            },
            { get: async (url, params) => (params.active ? [order] : []) }
        );

        await service.load.perform();

        assert.deepEqual(service.fleets, []);
        assert.deepEqual(service.activeOrders, [order]);
        assert.true(service.loaded);
    });
});
