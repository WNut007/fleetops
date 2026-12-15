import Service from '@ember/service';
import { module, test } from 'qunit';
import { settled } from '@ember/test-helpers';
import { setupTest } from 'dummy/tests/helpers';

class SocketStub extends Service {
    listened = [];
    callbacks = {};
    channels = [];
    closed = [];
    // Channels named here are only "subscribed" when subscribeNow() runs, like the real
    // service, which subscribes a moment after listen() returns.
    deferred = new Set();

    listen(name, callback) {
        this.listened.push(name);
        this.callbacks[name] = callback;
        if (!this.deferred.has(name)) {
            this.subscribeNow(name);
        }

        return Promise.resolve();
    }

    subscribeNow(name) {
        this.channels = [...this.channels, { name, close: () => this.closed.push(name) }];
    }

    closeChannels() {
        throw new Error('the scheduler must not close every channel');
    }
}

class StoreStub extends Service {
    pushed = [];

    pushPayload(modelName, payload) {
        this.pushed.push([modelName, payload]);
    }

    orders = [];
    queries = [];

    peekAll() {
        return this.orders;
    }

    async query(_model, params) {
        this.queries.push(params);
        const found = this.orders.filter((order) => (params.scheduled_at_isNull ? !order.scheduled_at : order.scheduled_at));
        found.meta = { total: params.scheduled_at_isNull ? 1846 : found.length, last_page: 1 };
        return found;
    }
}

module('Unit | Controller | operations/scheduler/index', function (hooks) {
    setupTest(hooks);

    hooks.beforeEach(function () {
        this.owner.register('service:socket', SocketStub);
        this.owner.register('service:store', StoreStub);
        this.socket = this.owner.lookup('service:socket');
        this.controller = this.owner.lookup('controller:operations/scheduler/index');
        this.controller.drivers = [{ id: 'driver_a' }, { id: 'driver_b' }, {}];
    });

    test('it listens on each driver channel and not on a company orders channel', async function (assert) {
        await this.controller.subscribeToRealTimeUpdates();
        await this.controller.subscribeToRealTimeUpdates();

        assert.deepEqual(this.socket.listened, ['driver.driver_a', 'driver.driver_b'], 'one listener per driver, opened once');
        assert.notOk(
            this.socket.listened.some((name) => name.startsWith('company.')),
            'the dead company orders channel is gone'
        );
    });

    test('teardown closes only the channels the board opened', async function (assert) {
        this.socket.subscribeNow('chat_channel.abc');
        await this.controller.subscribeToRealTimeUpdates();

        this.controller.unsubscribeFromRealTimeUpdates();
        await settled();

        assert.deepEqual(this.socket.closed.sort(), ['driver.driver_a', 'driver.driver_b'], 'chat and other channels stay open');

        this.controller.unsubscribeFromRealTimeUpdates();
        await settled();
        assert.strictEqual(this.socket.closed.length, 2, 'a second teardown has nothing to close');
    });

    test('teardown also closes a channel the socket subscribed after teardown began', async function (assert) {
        this.socket.deferred.add('driver.driver_b');
        await this.controller.subscribeToRealTimeUpdates();

        this.controller.unsubscribeFromRealTimeUpdates();
        assert.deepEqual(this.socket.closed, ['driver.driver_a']);

        this.socket.subscribeNow('driver.driver_b');
        await settled();

        assert.deepEqual(this.socket.closed, ['driver.driver_a', 'driver.driver_b']);
    });

    test('the delayed sweep leaves a channel the board opened again', async function (assert) {
        this.socket.deferred.add('driver.driver_b');
        await this.controller.subscribeToRealTimeUpdates();
        this.controller.unsubscribeFromRealTimeUpdates();

        // The board is entered again before the sweep runs.
        await this.controller.subscribeToRealTimeUpdates();
        this.socket.subscribeNow('driver.driver_b');
        await settled();

        assert.deepEqual(this.socket.closed, ['driver.driver_a']);
    });

    test('teardown prefers closing channels by name when the socket service supports it', async function (assert) {
        const closedByName = [];
        this.socket.closeChannel = (name) => closedByName.push(name);
        await this.controller.subscribeToRealTimeUpdates();

        this.controller.unsubscribeFromRealTimeUpdates();
        await settled();

        assert.deepEqual(closedByName, ['driver.driver_a', 'driver.driver_b']);
        assert.deepEqual(this.socket.closed, []);
    });

    test('driver events update the store but location pings do not', async function (assert) {
        const store = this.owner.lookup('service:store');
        await this.controller.subscribeToRealTimeUpdates();

        const callback = this.socket.callbacks['driver.driver_a'];
        callback({ event: 'driver.location_changed', data: { id: 'driver_a' } });
        callback({ event: 'driver.updated', data: {} });
        callback({ event: 'driver.updated', data: { id: 'driver_a', status: 'active' } });

        assert.deepEqual(store.pushed, [['driver', { driver: { id: 'driver_a', status: 'active' } }]]);
    });

    test('the board opens on today in day view and asks for another range once', async function (assert) {
        const store = this.owner.lookup('service:store');
        const { start, end } = this.controller.todayRange();
        assert.strictEqual(end - start, 86400000, 'one day');

        this.controller.viewRange = 'week';
        this.controller.openOnToday({ scheduled: [], unscheduled: { orders: [], total: 0 }, start, end });
        assert.strictEqual(this.controller.viewRange, 'day');

        const dayStart = new Date(this.controller.viewDate);
        dayStart.setHours(0, 0, 0, 0);
        const range = (days, length) => {
            const from = new Date(dayStart);
            from.setDate(from.getDate() + days);
            const to = new Date(from);
            to.setDate(to.getDate() + length);
            return { start: from, end: to };
        };

        this.controller.onDatesSet(range(0, 1));
        await settled();
        assert.strictEqual(store.queries.length, 0, 'today is already loaded by the route');

        this.controller.onDatesSet(range(1, 1));
        await settled();
        this.controller.onDatesSet(range(1, 1));
        await settled();
        assert.strictEqual(store.queries.length, 1, 'tomorrow is asked for once');
        const [from, to] = store.queries[0].scheduled_at.split(',').map((date) => new Date(date));
        assert.strictEqual(from.getTime(), end.getTime(), 'from the end of today');
        assert.strictEqual(to - from, 86399000, 'one day');
    });

    test('the not scheduled count is the total on the server, moved by what is scheduled here', async function (assert) {
        const store = this.owner.lookup('service:store');
        const order = { id: 'o1', status: 'created', scheduled_at: null };
        store.orders = [order, { id: 'o2', status: 'created', scheduled_at: null }];
        const { start, end } = this.controller.todayRange();
        this.controller.openOnToday({ scheduled: [], unscheduled: { orders: store.orders, total: 1846 }, start, end });

        assert.strictEqual(this.controller.unscheduledOrders.length, 2);
        assert.strictEqual(this.controller.unscheduledTotal, 1846);
        assert.true(this.controller.hasMoreUnscheduled);

        store.orders = [{ ...order, scheduled_at: new Date() }, store.orders[1]];
        this.controller._orderRevision += 1;
        assert.strictEqual(this.controller.unscheduledOrders.length, 1);
        assert.strictEqual(this.controller.unscheduledTotal, 1845);
    });
});
