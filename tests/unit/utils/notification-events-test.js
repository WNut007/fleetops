import { module, test } from 'qunit';
import { groupNotifications, eventKey, eventClass } from '@fleetbase/fleetops-engine/utils/notification-events';

// cc-review-1 §9 (notify.png): events grouped ออเดอร์ / ระหว่างขนส่ง / อื่น ๆ in a fixed order
const NS = ['Fleetbase', 'FleetOps', 'Notifications'];
const N = (cls, name = cls) => ({ definition: [...NS, cls].join(String.fromCharCode(92)), name });

module('Unit | Utility | notification-events', function () {
    test('maps a notification class to its key', function (assert) {
        assert.strictEqual(eventClass(N('OrderAssigned').definition), 'OrderAssigned');
        assert.strictEqual(eventKey(N('LateDeparture').definition), 'late-departure');
        assert.strictEqual(eventKey('Vendor/Something/Else'), null);
    });

    test('groups in page order, unknown events last, empty groups left out', function (assert) {
        const groups = groupNotifications([N('RouteDeviation'), N('OrderCompleted'), N('Something'), N('OrderAssigned'), N('LateDeparture')]);

        assert.deepEqual(
            groups.map((g) => [g.key, g.notifications.map((n) => eventClass(n.definition))]),
            [
                ['orders', ['OrderAssigned', 'OrderCompleted']],
                ['transit', ['LateDeparture', 'RouteDeviation']],
                ['other', ['Something']],
            ]
        );
        assert.deepEqual(
            groupNotifications([N('OrderPing')]).map((g) => g.key),
            ['orders']
        );
    });
});
