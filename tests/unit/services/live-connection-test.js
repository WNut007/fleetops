import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import { socketIsLive, OFF_AFTER_MS, FALLBACK_RELOAD_MS } from '@fleetbase/fleetops-engine/services/live-connection';

// SocketCluster client stand-in: state and the channels the server accepted.
function client(state, subscribed = []) {
    return { state, subscriptions: (includePending) => (includePending ? [...subscribed, 'pending.x'] : subscribed) };
}

module('Unit | Service | live-connection', function (hooks) {
    setupTest(hooks);

    hooks.beforeEach(function () {
        this.service = this.owner.lookup('service:live-connection');
        this.clock = 0;
        this.socketClient = client('open', ['company.1']);
        this.service.now = () => this.clock;
        this.service.client = () => this.socketClient;
        // Drive check() by hand: no real timer in the tests.
        this.service.start = () => {};
        this.calls = [];
        this.unwatch = this.service.watch((reason) => this.calls.push(reason));
    });

    hooks.afterEach(function () {
        this.unwatch();
    });

    test('live means connected with at least one accepted channel', function (assert) {
        assert.true(socketIsLive(client('open', ['user.1'])));
        assert.false(socketIsLive(client('open', [])), 'open but every channel refused (no token in enforce mode)');
        assert.false(socketIsLive(client('connecting', ['user.1'])));
        assert.false(socketIsLive(client('closed', ['user.1'])));
        assert.false(socketIsLive(null));
    });

    test('says nothing while live', function (assert) {
        for (let i = 0; i < 10; i++) {
            this.clock += 5000;
            this.service.check();
        }
        assert.false(this.service.isOff);
        assert.deepEqual(this.calls, []);
    });

    test('a short gap (token arriving after page open) is not reported', function (assert) {
        this.socketClient = client('open', []);
        this.service.check();
        this.clock += OFF_AFTER_MS - 1000;
        this.service.check();
        this.socketClient = client('open', ['company.1']);
        this.clock += 1000;
        this.service.check();
        assert.false(this.service.isOff);
        assert.deepEqual(this.calls, []);
    });

    test('off after the grace time, reloads every minute, catches up once when live again', function (assert) {
        this.socketClient = client('closed');
        this.service.check();
        this.clock += OFF_AFTER_MS;
        this.service.check();
        assert.true(this.service.isOff, 'off after the grace time');
        assert.deepEqual(this.calls, ['off']);

        this.clock += FALLBACK_RELOAD_MS - 1;
        this.service.check();
        assert.deepEqual(this.calls, ['off'], 'no reload before a minute');
        this.clock += 1;
        this.service.check();
        this.clock += FALLBACK_RELOAD_MS;
        this.service.check();
        assert.deepEqual(this.calls, ['off', 'reload', 'reload']);

        this.socketClient = client('open', ['company.1']);
        this.clock += 5000;
        this.service.check();
        assert.false(this.service.isOff);
        assert.deepEqual(this.calls, ['off', 'reload', 'reload', 'live']);
    });

    test('the last map to leave stops the check and clears the sign', function (assert) {
        this.socketClient = client('closed');
        this.service.check();
        this.clock += OFF_AFTER_MS;
        this.service.check();
        assert.true(this.service.isOff);

        this.unwatch();
        assert.false(this.service.isOff);
        assert.strictEqual(this.service.watchers.size, 0);
        this.unwatch = () => {};
    });

    test('a failing watcher does not stop the others', function (assert) {
        const unwatchBad = this.service.watch(() => {
            throw new Error('boom');
        });
        this.socketClient = client('closed');
        this.service.check();
        this.clock += OFF_AFTER_MS;
        this.service.check();
        assert.deepEqual(this.calls, ['off']);
        unwatchBad();
    });
});
