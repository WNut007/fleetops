import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click, triggerEvent, waitFor, findAll } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import Service from '@ember/service';
import { task } from 'ember-concurrency';
import * as XLSX from 'xlsx';
import { templateRows } from '@fleetbase/fleetops-engine/utils/order-import-sheet';

const ADDRESS = {
    provinces: [['กรุงเทพมหานคร', 'Bangkok']],
    districts: [['บางนา', 'Bang Na', 0, 'เขต']],
    rows: [['10260', 'บางนาใต้', 'Bang Na Tai', 0, 'แขวง', null, null]],
};

class OrderConfigActionsStub extends Service {
    @task *loadAll() {
        yield;
        return [];
    }
}

function xlsxFile(rows, name = 'orders.xlsx') {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'orders');
    const bytes = XLSX.write(book, { type: 'array', bookType: 'xlsx' });
    return new File([bytes], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

module('Integration | Component | order/bulk-import', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        this.owner.register('service:order-config-actions', OrderConfigActionsStub);
        this.owner.lookup('service:thai-address').setData(ADDRESS);
        this.orderConfig = { id: 'cfg-1', key: 'transport', name: 'Transport' };
        this.pickup = { id: 'p-wh', name: 'คลัง วังน้อย' };
    });

    test('the file picker waits for an order type and a pickup', async function (assert) {
        await render(hbs`<Order::BulkImport />`);
        assert.dom('[data-test-bulk-import-file] input[type="file"]').isDisabled();
        assert.dom('[data-test-bulk-import-template]').exists();
    });

    test('Thai template file: maps itself, then each order is checked and can be fixed', async function (assert) {
        await render(hbs`<Order::BulkImport @orderConfig={{this.orderConfig}} @pickup={{this.pickup}} />`);
        assert.dom('[data-test-bulk-import-file] input[type="file"]').isNotDisabled('order type and pickup came from the order page');

        const [header, example] = templateRows('th');
        const wrongPostcode = [...example];
        wrongPostcode[0] = 'PO-0002';
        wrongPostcode[10] = '10250';
        wrongPostcode[14] = '24';
        const noItem = [...example];
        noItem[0] = 'PO-0003';
        noItem[13] = '';
        const duplicate = [...example];
        duplicate[0] = 'PO-0004';
        await triggerEvent('[data-test-bulk-import-file] input[type="file"]', 'change', { files: [xlsxFile([['ใบสั่งส่ง ธ.ค.'], header, example, wrongPostcode, noItem, duplicate])] });
        await waitFor('[data-test-bulk-import-map]');

        assert.dom('[data-test-bulk-import-missing]').doesNotExist('every template column mapped');
        assert.dom('[data-test-bulk-import-map]').includesText('4');

        await click('[data-test-bulk-import-to-review]');
        assert.dom('[data-test-bulk-import-review]').exists();
        const statuses = () => findAll('[data-test-bulk-import-status]').map((el) => el.textContent.trim());
        assert.deepEqual(statuses(), ['Ready', 'Needs fix', 'Needs fix', 'Duplicate of row 3'], 'Excel row numbers (title row counted)');
        assert.dom('[data-test-bulk-import-ready]').hasText('1');

        await click('[data-test-bulk-import-row="4"] [data-test-bulk-import-fix]');
        assert.deepEqual(statuses(), ['Ready', 'Ready', 'Needs fix', 'Duplicate of row 3'], 'postcode fixed with one click');
        assert.dom('[data-test-bulk-import-create]').includesText('2');

        await click('[data-test-bulk-import-filter="fix"]');
        assert.dom('[data-test-bulk-import-row]').exists({ count: 1 });
        assert.dom('[data-test-bulk-import-row="5"] [data-test-bulk-import-cell="item_name"]').includesText('Required');
    });

    test('a file without the required columns cannot go on', async function (assert) {
        await render(hbs`<Order::BulkImport @orderConfig={{this.orderConfig}} @pickup={{this.pickup}} />`);
        await triggerEvent('[data-test-bulk-import-file] input[type="file"]', 'change', {
            files: [
                xlsxFile([
                    ['ชื่อร้าน', 'Qty'],
                    ['Big C', '3'],
                ]),
            ],
        });
        await waitFor('[data-test-bulk-import-map]');

        assert.dom('[data-test-bulk-import-missing]').exists();
        assert.dom('[data-test-bulk-import-to-review]').isDisabled();
    });
});
