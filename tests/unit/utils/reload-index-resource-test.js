import reloadIndexResource from '@fleetbase/fleetops-engine/utils/reload-index-resource';
import { module, test } from 'qunit';

module('Unit | Utility | reload-index-resource', function () {
    test('a compact list record (live map driver / vehicle) is reloaded before use', async function (assert) {
        let reloads = 0;
        const record = {
            meta: { _index_resource: true },
            reload() {
                reloads++;
                this.meta = {};
                return Promise.resolve(this);
            },
        };

        assert.strictEqual(await reloadIndexResource(record), record);
        assert.strictEqual(reloads, 1);

        await reloadIndexResource(record);
        assert.strictEqual(reloads, 1, 'a full record is not reloaded again');
    });

    test('full records and empty values are returned as they are', async function (assert) {
        let reloads = 0;
        const full = { meta: {}, reload: () => reloads++ };

        assert.strictEqual(await reloadIndexResource(full), full);
        assert.strictEqual(await reloadIndexResource(null), null);
        assert.strictEqual(await reloadIndexResource({ meta: { _index_resource: true } }).then((r) => r.meta._index_resource), true, 'no reload() -> unchanged');
        assert.strictEqual(reloads, 0);
    });
});
