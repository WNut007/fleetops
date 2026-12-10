import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';

module('Unit | Service | zone-actions', function (hooks) {
    setupTest(hooks);

    hooks.beforeEach(function () {
        const requests = (this.requests = []);
        this.owner.register(
            'service:geofence',
            class extends Service {
                openRequest(request) {
                    requests.push(request);
                }
            }
        );
    });

    test('edit boundary opens the live map and asks for edit mode on that zone', async function (assert) {
        const service = this.owner.lookup('service:zone-actions');
        const routes = [];
        Object.defineProperty(service, 'transitionTo', { value: (...args) => routes.push(args) });

        await service.transition.edit({ id: 'zone_1' });

        assert.deepEqual(routes, [['operations.orders.index', { queryParams: { layout: 'map' } }]]);
        assert.deepEqual(this.requests, [{ zone: 'zone_1', editing: 'zone_1' }]);
    });
});
