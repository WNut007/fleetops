import { module, test } from 'qunit';
import { intlLocale, percentChange } from '@fleetbase/fleetops-engine/components/widget/overview/base';
import { vehicleState, matches, MOVING_SPEED } from '@fleetbase/fleetops-engine/components/widget/overview/map';
import { typeKey } from '@fleetbase/fleetops-engine/components/widget/overview/exception-types';
import { utcLabel } from '@fleetbase/fleetops-engine/components/widget/overview/footer';

module('Unit | Component | widget/overview helpers', function () {
    test('intlLocale keeps the Gregorian year for Thai', function (assert) {
        assert.strictEqual(intlLocale('th-th'), 'th-TH-u-ca-gregory');
        assert.strictEqual(intlLocale('en-us'), 'en-US');
        assert.strictEqual(intlLocale(undefined), 'en-US');
    });

    test('percentChange', function (assert) {
        assert.strictEqual(percentChange(1260, 1705), -26.1);
        assert.strictEqual(percentChange(0.4, 0.2), 100);
        assert.strictEqual(percentChange(3, 0), null, 'no base to compare');
        assert.strictEqual(percentChange(null, 5), null);
    });

    test('vehicleState: offline, parked, moving', function (assert) {
        assert.strictEqual(vehicleState({ online: false, speed: 80 }), 'offline');
        assert.strictEqual(vehicleState({ online: true, speed: 0 }), 'parked');
        assert.strictEqual(vehicleState({ online: true, speed: MOVING_SPEED }), 'parked', 'at the threshold = parked');
        assert.strictEqual(vehicleState({ online: true, speed: 42 }), 'moving');
        assert.strictEqual(vehicleState({ online: true }), 'parked', 'no speed reported');
    });

    test('matches: every word, any field, case-insensitive, Thai', function (assert) {
        const v = { name: 'Toyota Hilux Revo #001', plate: '2ขธ 9939 ชลบุรี', driver: 'กิตติ บุญมา' };
        assert.true(matches('hilux', v.name, v.plate, v.driver));
        assert.true(matches('9939 กิตติ', v.name, v.plate, v.driver), 'words across fields');
        assert.true(matches('2ขธ', v.name, v.plate, v.driver));
        assert.false(matches('isuzu', v.name, v.plate, v.driver));
        assert.false(matches('   ', v.name), 'blank query matches nothing');
    });

    test('typeKey normalizes issue types and statuses', function (assert) {
        assert.strictEqual(typeKey('Payload Cargo'), 'payload-cargo');
        assert.strictEqual(typeKey('in_progress'), 'in-progress');
        assert.strictEqual(typeKey(null), 'other');
    });

    test('utcLabel', function (assert) {
        assert.strictEqual(utcLabel('+07:00'), 'UTC+7');
        assert.strictEqual(utcLabel('+05:30'), 'UTC+5:30');
        assert.strictEqual(utcLabel('-03:00'), 'UTC-3');
        assert.strictEqual(utcLabel(null), 'UTC');
    });
});
