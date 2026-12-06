import { module, test } from 'qunit';
import { lineWeightKg, unitWeightOf, weightAttrs, totals, sortRows, filterRows, paginate, pageCount, UndoStack } from '@fleetbase/fleetops-engine/utils/item-grid';

const rows = (n) => Array.from({ length: n }, (_, i) => ({ entity: { name: `Item ${i + 1}`, sku: `SKU-${i + 1}` }, line: i + 1 }));

module('Unit | Utility | item-grid', function () {
    test('line weight = quantity × weight per unit; older lines fall back to their own weight', function (assert) {
        assert.strictEqual(lineWeightKg({ meta: { quantity: 12, unit_weight: 2.5 } }), 30);
        assert.strictEqual(lineWeightKg({ weight: '2', weight_unit: 't' }), 2000);
        assert.strictEqual(lineWeightKg({}), 0);
        assert.strictEqual(unitWeightOf({ weight: '40', weight_unit: 'kg', meta: { quantity: 4 } }), 10);
    });

    test('changing quantity keeps the stored line weight in step', function (assert) {
        const attrs = weightAttrs({ meta: { quantity: 2, unit_weight: 5, unit: 'ลัง' } }, { quantity: 3 });
        assert.deepEqual(attrs, { meta: { quantity: 3, unit_weight: 5, unit: 'ลัง' }, weight: '15', weight_unit: 'kg' });
    });

    test('totals cover every line', function (assert) {
        const t = totals([{ meta: { quantity: 2, unit_weight: 10 } }, { meta: { quantity: 1, unit_weight: 0.5 }, declared_value: '1,200' }]);
        assert.deepEqual(t, { lines: 2, quantity: 3, weight: 20.5, value: 1200 });
    });

    test('newest first only changes the view; line numbers stay', function (assert) {
        const sorted = sortRows(rows(3), 'newest');
        assert.deepEqual(
            sorted.map((r) => r.line),
            [3, 2, 1]
        );
        assert.deepEqual(
            sortRows(rows(3), 'line').map((r) => r.line),
            [1, 2, 3]
        );
    });

    test('search matches name, SKU or line number', function (assert) {
        assert.deepEqual(
            filterRows(rows(12), 'sku-11').map((r) => r.line),
            [11]
        );
        assert.strictEqual(filterRows(rows(12), '').length, 12);
    });

    test('paging: 50 a page, clamped, with from/to', function (assert) {
        const all = rows(120);
        assert.strictEqual(pageCount(120, 50), 3);
        const last = paginate(all, 9, 50);
        assert.strictEqual(last.page, 3);
        assert.strictEqual(last.rows.length, 20);
        assert.deepEqual([last.from, last.to], [101, 120]);
        assert.deepEqual(paginate([], 1, 50), { rows: [], page: 1, pages: 1, from: 0, to: 0 });
    });

    test('500 lines: sort + filter + page stays well under 100 ms', function (assert) {
        const all = rows(500);
        const start = performance.now();
        for (let i = 0; i < 20; i++) paginate(sortRows(filterRows(all, 'item'), 'newest'), 1, 50);
        assert.ok((performance.now() - start) / 20 < 100);
    });

    test('undo runs the steps backwards', function (assert) {
        const log = [];
        const stack = new UndoStack(2);
        stack.push({ undo: () => log.push('a') });
        stack.push({ undo: () => log.push('b') });
        stack.push({ undo: () => log.push('c') });
        assert.strictEqual(stack.size, 2, 'oldest dropped over the limit');
        stack.undo();
        stack.undo();
        assert.strictEqual(stack.undo(), null);
        assert.deepEqual(log, ['c', 'b']);
    });
});
