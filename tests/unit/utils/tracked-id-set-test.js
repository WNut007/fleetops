import { module, test } from 'qunit';
import TrackedIdSet from '@fleetbase/fleetops-engine/utils/tracked-id-set';

module('Unit | Utility | tracked-id-set', function () {
    test('add, toggle, delete and clear keep has/size/toArray in step', function (assert) {
        const set = new TrackedIdSet(['a']);
        assert.true(set.has('a'));
        assert.false(set.has('b'));
        set.add('b').add('b').add(null);
        assert.strictEqual(set.size, 2, 'duplicates and empty ids are ignored');
        assert.false(set.toggle('a'), 'toggle off returns false');
        assert.true(set.toggle('c'), 'toggle on returns true');
        assert.deepEqual(set.toArray().sort(), ['b', 'c']);
        assert.deepEqual([...set].sort(), ['b', 'c'], 'iterable');
        assert.true(set.delete('b'));
        assert.false(set.delete('b'), 'deleting a missing id returns false');
        set.clear();
        assert.strictEqual(set.size, 0);
        assert.false(set.has('c'));
    });

    test('a selection survives reloading the order list (ids, not objects)', function (assert) {
        const set = new TrackedIdSet();
        set.add('order_1');
        const reloaded = [{ public_id: 'order_1' }, { public_id: 'order_2' }];
        assert.deepEqual(
            reloaded.filter((o) => set.has(o.public_id)).map((o) => o.public_id),
            ['order_1']
        );
    });
});
