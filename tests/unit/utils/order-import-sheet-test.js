import { module, test } from 'qunit';
import {
    autoMap,
    applySavedMapping,
    mappingToSave,
    missingRequired,
    findHeaderRow,
    toRecords,
    parseDate,
    parseTime,
    parseTemperature,
    matchPlace,
    groupOrders,
    checkOrder,
    splitByCapacity,
    summarize,
    templateRows,
} from '@fleetbase/fleetops-engine/utils/order-import-sheet';

const thaiAddress = {
    loaded: true,
    lookupPostcode: (code) => (code === '10260' ? [{ postcode: '10260', tambon: 'บางนาใต้', amphoe: 'บางนา', province: 'กรุงเทพมหานคร' }] : []),
    search: (text) => (text.includes('บางนาใต้') ? [{ postcode: '10260', tambon: 'บางนาใต้', amphoe: 'บางนา', province: 'กรุงเทพมหานคร' }] : []),
};

const order = (values, more = []) => ({ key: 'k', records: [{ row: 2, values }, ...more.map((v, i) => ({ row: 3 + i, values: v }))] });
const good = {
    dropoff_name: 'Big C บางนา',
    dropoff_address: '1 ถ.บางนา-ตราด',
    dropoff_tambon: 'บางนาใต้',
    dropoff_province: 'กรุงเทพมหานคร',
    dropoff_postcode: '10260',
    item_name: 'น้ำดื่ม',
    quantity: '12',
    unit_weight: '7.5',
    date: '15/12/2569',
};

module('Unit | Utility | order-import-sheet', function () {
    test('the Thai template maps itself; customer headers map by alias', function (assert) {
        const [header] = templateRows('th');
        const mapping = autoMap(header);
        assert.strictEqual(Object.keys(mapping).length, header.length, 'every template column');
        assert.deepEqual(missingRequired(mapping), []);

        const custom = autoMap(['ลำดับ', 'PO', 'ชื่อร้าน', 'ที่อยู่จัดส่ง (บ้านเลขที่ ถนน)', 'Qty', 'ชื่อสินค้า']);
        assert.deepEqual(custom, { 1: 'reference', 2: 'dropoff_name', 3: 'dropoff_address', 4: 'quantity', 5: 'item_name' });
    });

    test('a remembered mapping is applied by header text', function (assert) {
        const headers = ['Ship To', 'Desc', 'Q'];
        const saved = mappingToSave(headers, { 0: 'dropoff_name', 1: 'item_name', 2: 'quantity' });
        assert.deepEqual(applySavedMapping(['q', 'ship to', 'x', 'desc'], saved), { 0: 'quantity', 1: 'dropoff_name', 3: 'item_name' });
        assert.deepEqual(missingRequired({ 0: 'item_name' }), ['dropoff_address']);
    });

    test('title rows above the header are skipped; blank rows dropped', function (assert) {
        const rows = [['ใบสั่งส่งสินค้า ธันวาคม'], [], ['จุดส่ง', 'ที่อยู่จุดส่ง', 'สินค้า'], ['A', 'ที่อยู่ A', 'น้ำ'], ['', '', ''], ['B', 'ที่อยู่ B', 'ข้าว']];
        const headerRow = findHeaderRow(rows);
        assert.strictEqual(headerRow, 2);
        const records = toRecords(rows, headerRow, autoMap(rows[headerRow]));
        assert.deepEqual(
            records.map((r) => [r.row, r.values.dropoff_name]),
            [
                [4, 'A'],
                [6, 'B'],
            ],
            'Excel row numbers'
        );
    });

    test('dates: Thai Buddhist years, d/m/y, ISO and Excel serials', function (assert) {
        assert.strictEqual(parseDate('15/12/2569'), '2026-12-15');
        assert.strictEqual(parseDate('5/1/26'), '2026-01-05');
        assert.strictEqual(parseDate('2026-12-15'), '2026-12-15');
        assert.strictEqual(parseDate('46371'), '2026-12-15');
        assert.strictEqual(parseDate('31/02/2026'), null, 'no 31 Feb');
        assert.strictEqual(parseDate('พรุ่งนี้'), null);
    });

    test('times and temperatures', function (assert) {
        assert.strictEqual(parseTime('8'), '08:00');
        assert.strictEqual(parseTime('13.30 น.'), '13:30');
        assert.strictEqual(parseTime('0.5'), '12:00');
        assert.strictEqual(parseTime('25:00'), null);
        assert.strictEqual(parseTemperature('แช่เย็น 2-8°C'), 'chilled');
        assert.strictEqual(parseTemperature('Frozen'), 'frozen');
        assert.strictEqual(parseTemperature(''), null);
        assert.strictEqual(parseTemperature('ร้อน'), undefined);
    });

    test('saved places match by name ignoring prefixes and spacing', function (assert) {
        const places = [
            { id: 'p1', name: 'บจก. บิ๊กซี บางนา' },
            { id: 'p2', name: 'Lotus พระราม 2' },
        ];
        assert.strictEqual(matchPlace('บิ๊กซี  บางนา', places).id, 'p1');
        assert.strictEqual(matchPlace('lotus พระราม2', places).id, 'p2');
        assert.strictEqual(matchPlace('ร้าน', places), null);
    });

    test('rows with the same reference are one order', function (assert) {
        const records = [
            { row: 2, values: { reference: 'PO-1', item_name: 'a' } },
            { row: 3, values: { reference: '', item_name: 'b' } },
            { row: 4, values: { reference: 'PO-1', item_name: 'c' } },
        ];
        const orders = groupOrders(records);
        assert.deepEqual(
            orders.map((o) => o.records.map((r) => r.row)),
            [[2, 4], [3]]
        );
    });

    test('a clean order is ready', function (assert) {
        const result = checkOrder(order(good), { thaiAddress, seen: new Map() });
        assert.strictEqual(result.status, 'ready');
        assert.strictEqual(result.weight, 90);
    });

    test('a wrong postcode needs fixing and offers the postcode of the ตำบล', function (assert) {
        const result = checkOrder(order({ ...good, dropoff_postcode: '10250' }), { thaiAddress });
        assert.strictEqual(result.status, 'fix');
        const postcode = result.issues.find((i) => i.field === 'dropoff_postcode');
        assert.strictEqual(postcode.code, 'postcode-unknown');
        assert.deepEqual(postcode.fix, { field: 'dropoff_postcode', value: '10260' });
    });

    test('bad numbers and missing items are errors per row', function (assert) {
        const result = checkOrder(order(good, [{ item_name: '', quantity: 'สิบ' }]), { thaiAddress });
        assert.strictEqual(result.status, 'fix');
        assert.deepEqual(
            result.issues.map((i) => [i.row, i.field, i.code]),
            [
                [3, 'item_name', 'required'],
                [3, 'quantity', 'bad-number'],
            ]
        );
    });

    test('duplicates point at the first row; over capacity offers a split', function (assert) {
        const seen = new Map();
        checkOrder(order(good), { thaiAddress, seen });
        const again = checkOrder({ key: 'k2', records: [{ row: 9, values: good }] }, { thaiAddress, seen });
        assert.strictEqual(again.status, 'duplicate');
        assert.strictEqual(again.duplicateOf, 2);

        const heavy = checkOrder(order(good), { thaiAddress, capacityKg: 50 });
        assert.strictEqual(heavy.status, 'check');
        assert.true(heavy.issues.find((i) => i.code === 'over-capacity').fix.split);
    });

    test('split keeps whole rows under the capacity', function (assert) {
        const big = order({ ...good, quantity: '4', unit_weight: '10' }, [
            { item_name: 'b', quantity: '3', unit_weight: '10' },
            { item_name: 'c', quantity: '2', unit_weight: '10' },
        ]);
        const parts = splitByCapacity(big, 50);
        assert.deepEqual(
            parts.map((p) => p.records.map((r) => r.row)),
            [[2], [3, 4]]
        );
        assert.strictEqual(parts[1].splitOf, 2);
    });

    test('summary counts', function (assert) {
        const s = summarize([
            { status: 'ready', weight: 10, order: { records: [1, 2] } },
            { status: 'fix', weight: 5, order: { records: [1] } },
            { status: 'duplicate', weight: 0, order: { records: [1] } },
        ]);
        assert.deepEqual(s, { total: 3, ready: 1, fix: 1, check: 0, duplicate: 1, weight: 15, lines: 4 });
    });
});
