import { module, test } from 'qunit';
import mapChip, { mapChipText } from '@fleetbase/fleetops-engine/utils/map-chip';
import { markerChipContent, chipTooltipOptions } from '@fleetbase/fleetops-engine/utils/live-map-markers';
import { buildPlaceAddressTooltip, buildRoutePointMarkerPresentation } from '@fleetbase/fleetops-engine/utils/route-visualization';

module('Unit | Utility | map chip and stop tooltip', function () {
    test('marker chip text per type', function (assert) {
        assert.strictEqual(mapChipText(markerChipContent('vehicle', { display_name: 'Isuzu #032', plate_number: 'TRK-032' })), 'Isuzu #032 · TRK-032');
        assert.strictEqual(mapChipText(markerChipContent('vehicle', { name: 'TRK-1', plate_number: 'TRK-1' })), 'TRK-1', 'no repeated plate');
        assert.strictEqual(mapChipText(markerChipContent('driver', { name: 'Kitti', vehicle_name: 'Van 7' })), 'Kitti · Van 7');
        assert.strictEqual(mapChipText(markerChipContent('place', { name: 'QA ลูกค้า ร้าน 3', address: 'x' })), 'QA ลูกค้า ร้าน 3');
        assert.strictEqual(markerChipContent('place', {}).icon, 'buildings');
    });

    test('the chip is text, not HTML, and sits above the marker', function (assert) {
        const el = mapChip({ icon: 'truck', text: '<img src=x onerror=alert(1)>' });
        assert.strictEqual(el.className, 'sc-map-chip');
        assert.ok(el.querySelector('svg.ph-truck'), 'the truck icon');
        assert.notOk(el.querySelector('img'), 'no injected element');
        assert.strictEqual(el.querySelector('.sc-map-chip-text').textContent, '<img src=x onerror=alert(1)>');

        const options = chipTooltipOptions(24);
        assert.strictEqual(options.direction, 'top');
        assert.deepEqual(options.offset, [0, -16]);
        assert.false(options.sticky, 'does not follow the cursor over the marker');
        assert.strictEqual(options.className, 'sc-map-tip');
    });

    test('order stop tooltip: Thai role, tracking + status, escaped address', function (assert) {
        const intl = { t: (key, { number } = {}) => ({ 'fleetops-ui.components.map.route-stop.pickup': 'จุดรับ', 'order-status-pill.in-transit': 'กำลังขนส่ง' })[key] ?? `${key}:${number}` };
        const routePoint = { role: 'pickup', place: { name: '<b>Shop</b>', street1: 'ถ.รังสิต', district: 'ธัญบุรี' } };
        const order = { tracking: 'DSV1TH', status: 'in_transit', driver_assigned_uuid: 'd' };
        const presentation = buildRoutePointMarkerPresentation(routePoint, '#2563eb', { intl, order });
        const el = document.createElement('div');
        el.innerHTML = presentation.tooltip;

        assert.strictEqual(presentation.title, 'จุดรับ');
        assert.strictEqual(el.querySelector('.sc-stop-tip-role').textContent, 'จุดรับ');
        assert.strictEqual(el.querySelector('.sc-stop-tip-tracking').textContent, 'DSV1TH');
        assert.strictEqual(el.querySelector('.sc-status-pill').textContent, 'กำลังขนส่ง');
        assert.ok(el.querySelector('.sc-status-pill--progress'));
        assert.strictEqual(el.querySelector('.sc-stop-tip-name').textContent, '<b>Shop</b>', 'names stay text');
        assert.notOk(el.querySelector('b'));
        assert.strictEqual(el.querySelector('.sc-stop-tip-address').textContent, 'ถ.รังสิต, ธัญบุรี');
        assert.ok(presentation.tooltipOptions.className.includes('sc-map-tip--card'));
    });

    test('without intl or order the stop tooltip keeps the English role and no pill', function (assert) {
        const el = document.createElement('div');
        el.innerHTML = buildPlaceAddressTooltip('Dropoff', { name: 'WH', street1: 'Main' }, { role: 'dropoff' });
        assert.strictEqual(el.querySelector('.sc-stop-tip-role').textContent, 'Dropoff');
        assert.notOk(el.querySelector('.sc-status-pill'));
        assert.strictEqual(buildRoutePointMarkerPresentation({ role: 'waypoint', stopNumber: 2 }, '#000').title, 'Stop 2');
    });

    test('a place with only a one-line address shows that address under the name', function (assert) {
        const el = document.createElement('div');
        el.innerHTML = buildPlaceAddressTooltip('Dropoff', { name: 'ร้าน 3', address: 'ร้าน 3 - 30 ถนนวิภาวดีรังสิต, ดอนเมือง' }, { role: 'dropoff' });
        assert.strictEqual(el.querySelector('.sc-stop-tip-name').textContent, 'ร้าน 3');
        assert.strictEqual(el.querySelector('.sc-stop-tip-address').textContent, 'ร้าน 3 - 30 ถนนวิภาวดีรังสิต, ดอนเมือง');
    });
});
