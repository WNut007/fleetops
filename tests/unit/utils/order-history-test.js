import { module, test } from 'qunit';
import { savedPlaces, repeatPlan, stopsOf, entityCopyAttrs, itemSuggestions, matchSuggestions } from '@fleetbase/fleetops-engine/utils/order-history';

const place = (id, name) => ({ id, name });
const WH = place('p-wh', 'คลัง วังน้อย');
const BIGC = place('p-bigc', 'Big C บางนา');
const LOTUS = place('p-lotus', 'Lotus พระราม 2');

const simple = (pickup, dropoff, entities = []) => ({ payload: { pickup, dropoff, waypoints: [], entities } });
const multi = (...stops) => ({ payload: { pickup: null, dropoff: null, waypoints: stops.map((p) => ({ place: p })), entities: [] } });

module('Unit | Utility | order-history', function () {
    test('stops are waypoints in order, or pickup then drop-off', function (assert) {
        assert.deepEqual(stopsOf(simple(WH, BIGC)), [WH, BIGC]);
        assert.deepEqual(stopsOf(multi(WH, BIGC, LOTUS)), [WH, BIGC, LOTUS]);
        assert.deepEqual(stopsOf(null), []);
    });

    test('saved places: most used first, the usual pickup marked', function (assert) {
        const orders = [simple(WH, BIGC), simple(WH, LOTUS), multi(WH, BIGC, LOTUS), simple(WH, BIGC)];
        const places = savedPlaces(orders);
        assert.deepEqual(
            places.map((p) => [p.place.name, p.count, p.role]),
            [
                ['คลัง วังน้อย', 4, 'pickup'],
                ['Big C บางนา', 3, 'dropoff'],
                ['Lotus พระราม 2', 2, 'dropoff'],
            ]
        );
        assert.strictEqual(savedPlaces(orders, 1).length, 1, 'limit');
    });

    test('repeat copies stops, items and notes but no ids or tracking', function (assert) {
        const order = {
            notes: 'ส่งก่อน 10 โมง',
            order_config_uuid: 'cfg-1',
            order_config: { name: 'ขนส่ง' },
            payload: {
                pickup: WH,
                dropoff: BIGC,
                waypoints: [],
                entities: [{ id: 'e1', public_id: 'entity_x', tracking: 'T1', name: 'น้ำดื่ม', weight: '90', weight_unit: 'kg', meta: { quantity: 12 }, destination_uuid: 'p-bigc' }],
            },
        };
        const plan = repeatPlan(order);
        assert.false(plan.multi);
        assert.strictEqual(plan.pickup, WH);
        assert.strictEqual(plan.dropoff, BIGC);
        assert.deepEqual(plan.entities, [{ name: 'น้ำดื่ม', weight: '90', weight_unit: 'kg', meta: { quantity: 12 }, destination_uuid: 'p-bigc', type: 'entity' }]);
        assert.strictEqual(plan.notes, 'ส่งก่อน 10 โมง');
        assert.strictEqual(plan.orderConfigName, 'ขนส่ง');
    });

    test('a copied item gets its own meta object', function (assert) {
        const meta = { quantity: 2 };
        const attrs = entityCopyAttrs({ name: 'x', meta });
        attrs.meta.quantity = 5;
        assert.strictEqual(meta.quantity, 2);
    });

    test('item suggestions: most ordered first, "frequent" from 3 orders, last known weight per unit', function (assert) {
        const water = (w) => ({ name: 'น้ำดื่ม 600 มล.', sku: 'W600', meta: { unit: 'แพ็ค', unit_weight: w } });
        const orders = [1, 2, 3].map(() => simple(WH, BIGC, [water(7.5)]));
        orders.push(simple(WH, BIGC, [{ name: 'ข้าวสาร 5 กก.', meta: {} }, { name: '  ' }]));
        const list = itemSuggestions(orders);
        assert.deepEqual(list[0], { name: 'น้ำดื่ม 600 มล.', sku: 'W600', unit: 'แพ็ค', unitWeight: 7.5, count: 3, frequent: true });
        assert.strictEqual(list.length, 2, 'blank names skipped');
        assert.false(list[1].frequent);
        assert.deepEqual(
            matchSuggestions(list, 'w600').map((i) => i.name),
            ['น้ำดื่ม 600 มล.'],
            'SKU matches too'
        );
        assert.strictEqual(matchSuggestions(list, '', 1).length, 1);
    });
});
