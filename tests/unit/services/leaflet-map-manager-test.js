import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';

module('Unit | Service | leaflet-map-manager', function (hooks) {
    setupTest(hooks);

    test('it exists', function (assert) {
        let service = this.owner.lookup('service:leaflet-map-manager');
        assert.ok(service);
    });

    test('releaseMap clears the map only while it is still current, and waitForMap waits for the next one', async function (assert) {
        const service = this.owner.lookup('service:leaflet-map-manager');
        const first = { livemap: 'first' };
        const second = { livemap: 'second' };

        service.setMap(first);
        assert.strictEqual(await service.waitForMap(), first);

        service.releaseMap(first);
        assert.strictEqual(service.map, null, 'released map is forgotten');
        assert.strictEqual(service._livemap, null);

        const waiting = service.waitForMap({ timeoutMs: 1000 });
        service.setMap(second);
        assert.strictEqual(await waiting, second, 'a caller waiting after release gets the new map');

        service.releaseMap(first);
        assert.strictEqual(service.map, second, 'a late release of the old map keeps the new one');
    });
});
