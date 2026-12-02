import vehicleMotionState, { MOVING_SPEED_KMH } from '@fleetbase/fleetops-engine/utils/vehicle-motion-state';
import compassPoint from '@fleetbase/fleetops-engine/utils/compass-point';
import relativeAge from '@fleetbase/fleetops-engine/utils/relative-age';
import { themeColor, withAlpha } from '@fleetbase/fleetops-engine/utils/theme-color';
import { module, test } from 'qunit';

module('Unit | Utility | vehicle card utils', function () {
    test('vehicleMotionState: offline / moving / parked', function (assert) {
        assert.strictEqual(vehicleMotionState({ online: false, speed: 80 }), 'offline', 'not reporting wins over speed');
        assert.strictEqual(vehicleMotionState(null), 'offline');
        assert.strictEqual(vehicleMotionState({ online: true, speed: MOVING_SPEED_KMH }), 'moving');
        assert.strictEqual(vehicleMotionState({ online: true, speed: '46' }), 'moving', 'numeric strings count');
        assert.strictEqual(vehicleMotionState({ online: true, speed: 2 }), 'parked');
        assert.strictEqual(vehicleMotionState({ online: true, speed: null }), 'parked', 'unknown speed while online = parked');
    });

    test('compassPoint: 8 points, wraps, null for missing', function (assert) {
        assert.strictEqual(compassPoint(0), 'n');
        assert.strictEqual(compassPoint(66), 'ne');
        assert.strictEqual(compassPoint(90), 'e');
        assert.strictEqual(compassPoint(200), 's');
        assert.strictEqual(compassPoint(338), 'n', '338 rounds to north');
        assert.strictEqual(compassPoint(-90), 'w');
        assert.strictEqual(compassPoint(720 + 135), 'se');
        assert.strictEqual(compassPoint(null), null);
        assert.strictEqual(compassPoint('abc'), null);
    });

    test('relativeAge: now / minutes / hours / days', function (assert) {
        const now = Date.parse('2026-12-02T12:00:00Z');
        assert.deepEqual(relativeAge('2026-12-02T11:59:40Z', now), { unit: 'now', count: 0 });
        assert.deepEqual(relativeAge('2026-12-02T11:45:00Z', now), { unit: 'minutes', count: 15 });
        assert.deepEqual(relativeAge('2026-12-02T09:00:00Z', now), { unit: 'hours', count: 3 });
        assert.deepEqual(relativeAge('2026-11-29T12:00:00Z', now), { unit: 'days', count: 3 });
        assert.strictEqual(relativeAge(null, now), null);
        assert.strictEqual(relativeAge('not a date', now), null);
    });

    test('themeColor reads the CSS variable, withAlpha converts hex', function (assert) {
        document.documentElement.style.setProperty('--sc-test-color', '#1f4d2b');
        assert.strictEqual(themeColor('--sc-test-color', '#000'), '#1f4d2b');
        assert.strictEqual(themeColor('--sc-missing-token', '#123456'), '#123456', 'fallback when unset');
        document.documentElement.style.removeProperty('--sc-test-color');
        assert.strictEqual(withAlpha('#1f4d2b', 0.2), 'rgba(31, 77, 43, 0.2)');
        assert.strictEqual(withAlpha('#fff', 1), 'rgba(255, 255, 255, 1)');
        assert.strictEqual(withAlpha('rgb(1, 2, 3)', 0.5), 'rgba(1, 2, 3, 0.5)');
    });
});
