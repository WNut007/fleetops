import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click, fillIn, settled } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { setupIntl } from 'ember-intl/test-support';
import TrackedIdSet from '@fleetbase/fleetops-engine/utils/tracked-id-set';

const VEHICLES = [
    { public_id: 'v1', display_name: 'Truck A', status: 'available', driver_name: 'Somchai' },
    { public_id: 'v2', display_name: 'Truck B', status: 'available' },
    { public_id: 'v3', display_name: 'Van C', status: 'in_service', driver_name: 'Nok' },
    { public_id: 'v4', display_name: 'Van D', status: 'maintenance' },
];
const DRIVERS = [
    { public_id: 'd1', name: 'Somchai', status: 'active', vehicle_uuid: 'x' },
    { public_id: 'd2', name: 'Nok', status: 'active', current_job_uuid: 'j', vehicle_uuid: 'y' },
    { public_id: 'd3', name: 'Lek', status: 'active' },
];

const counts = () =>
    [...document.querySelectorAll('[data-test-resource-chip]')].map((b) => `${b.dataset.testResourceChip}:${b.querySelector('[data-test-resource-chip-count]').textContent.trim()}`);
const tabCount = (i) => Number(document.querySelectorAll('.resource-panel > div:first-child button')[i].textContent.match(/\((\d+)\)/)[1]);

module('Integration | Component | orchestrator/resource-panel', function (hooks) {
    setupRenderingTest(hooks);
    setupIntl(hooks, 'en-us');

    hooks.beforeEach(function () {
        this.setProperties({ vehicles: VEHICLES, drivers: DRIVERS, vs: new TrackedIdSet(), ds: new TrackedIdSet(), noop() {} });
    });

    const renderPanel = () =>
        render(
            hbs`<Orchestrator::ResourcePanel @vehicles={{this.vehicles}} @drivers={{this.drivers}} @selectedVehicleIds={{this.vs}} @selectedDriverIds={{this.ds}} @onToggleVehicle={{this.noop}} @onToggleDriver={{this.noop}} />`
        );

    test('vehicle chips: each shows its count, filters the list and the tab count', async function (assert) {
        await renderPanel();
        assert.deepEqual(counts(), ['all:4', 'available:2', 'no-driver:2']);
        assert.dom('[data-test-resource-chip="all"]').hasAttribute('aria-checked', 'true').hasClass('is-active');

        await click('[data-test-resource-chip="available"]');
        assert.dom('[data-test-resource-vehicle]').exists({ count: 2 });
        assert.strictEqual(tabCount(0), 2, 'tab shows the filtered count');
        assert.dom('[data-test-resource-chip="available"]').hasAttribute('aria-checked', 'true');
        assert.dom('[data-test-resource-chip="all"]').hasAttribute('aria-checked', 'false', 'single-select');

        await click('[data-test-resource-chip="no-driver"]');
        assert.deepEqual(
            [...document.querySelectorAll('[data-test-resource-vehicle]')].map((r) => r.textContent.includes('Van D') || r.textContent.includes('Truck B')),
            [true, true]
        );
        assert.strictEqual(tabCount(0), 2);

        await click('[data-test-resource-chip="all"]');
        assert.dom('[data-test-resource-vehicle]').exists({ count: 4 });
    });

    test('vehicle chips combine with the search box', async function (assert) {
        await renderPanel();
        await fillIn('.resource-panel input', 'truck');
        assert.deepEqual(counts(), ['all:2', 'available:2', 'no-driver:1'], 'chip counts follow the search');
        await click('[data-test-resource-chip="no-driver"]');
        assert.dom('[data-test-resource-vehicle]').exists({ count: 1 });
        assert.dom('[data-test-resource-vehicle]').includesText('Truck B');
        assert.strictEqual(tabCount(0), 1);
    });

    test('driver chips: ทั้งหมด / ว่าง / ไม่มีรถ', async function (assert) {
        await renderPanel();
        await click(document.querySelectorAll('.resource-panel > div:first-child button')[1]);
        assert.deepEqual(counts(), ['all:3', 'available:2', 'no-vehicle:1']);
        await click('[data-test-resource-chip="available"]');
        assert.dom('[data-test-resource-driver]').exists({ count: 2 });
        assert.strictEqual(tabCount(1), 2);
        await click('[data-test-resource-chip="no-vehicle"]');
        assert.dom('[data-test-resource-driver]').exists({ count: 1 });
        assert.dom('[data-test-resource-driver]').includesText('Lek');
    });

    test('a selected row gets the selected style from the tracked set', async function (assert) {
        await renderPanel();
        assert.dom('[data-test-resource-vehicle].is-selected').doesNotExist();
        this.vs.add('v2');
        await settled();
        assert.dom('[data-test-resource-vehicle].is-selected').exists({ count: 1 });
        assert.dom('[data-test-resource-vehicle].is-selected').hasAttribute('aria-pressed', 'true').includesText('Truck B');
    });
});
