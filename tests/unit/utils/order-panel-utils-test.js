import orderStatusDisplay, { ORDER_STATUS_MAP } from '@fleetbase/fleetops-engine/utils/order-status-display';
import shortAddress from '@fleetbase/fleetops-engine/utils/short-address';
import gpsStaleness from '@fleetbase/fleetops-engine/utils/gps-staleness';
import { module, test } from 'qunit';

module('Unit | Utility | order panel utils', function () {
    test('status mapping: codes -> label key + colour category', function (assert) {
        const tone = (status, extra = {}) => orderStatusDisplay({ status, driver_assigned_uuid: 'd1', ...extra });

        assert.deepEqual([tone('created').key, tone('created').tone], ['created', 'closed']);
        assert.deepEqual(
            [tone('created', { driver_assigned_uuid: null }).key, tone('created', { driver_assigned_uuid: null }).tone],
            ['awaiting-assignment', 'closed'],
            'created without a driver = to assign'
        );
        assert.strictEqual(tone('dispatched').tone, 'pending');
        assert.strictEqual(tone('started').tone, 'progress');
        assert.strictEqual(tone('enroute').tone, 'progress');
        assert.strictEqual(tone('driver_enroute').key, 'enroute');
        assert.deepEqual([tone('arrived_port').key, tone('arrived_port').tone], ['arrived-port', 'pending'], 'custom config status: Arrived port');
        assert.deepEqual([tone('customs_cleared').key, tone('customs_cleared').tone], ['customs-cleared', 'complete'], 'custom config status: Customs cleared');
        assert.strictEqual(tone('completed').tone, 'complete');
        assert.strictEqual(tone('order_canceled').key, 'canceled');
        assert.strictEqual(tone('canceled').tone, 'closed');
        assert.strictEqual(tone('failed').tone, 'over');
        assert.strictEqual(tone('Customs Cleared').key, 'customs-cleared', 'codes are normalised');
    });

    test('an unknown status keeps the config name in the progress colour', function (assert) {
        const withName = orderStatusDisplay({ status: 'loaded_on_vessel', latest_status_code: 'LOADED_ON_VESSEL', latest_status: 'Loaded on vessel' });
        assert.false(withName.known);
        assert.strictEqual(withName.key, null);
        assert.strictEqual(withName.tone, 'progress');
        assert.strictEqual(withName.fallbackLabel, 'Loaded on vessel', 'the order config activity name');

        const withoutName = orderStatusDisplay({ status: 'gate_out' });
        assert.strictEqual(withoutName.fallbackLabel, 'Gate out', 'humanised code when the name is not loaded');
    });

    test('every mapped key has a colour category', function (assert) {
        const tones = new Set(['closed', 'pending', 'progress', 'complete', 'over']);
        for (const [code, entry] of Object.entries(ORDER_STATUS_MAP)) {
            assert.true(tones.has(entry.tone), `${code} -> ${entry.tone}`);
        }
    });

    test('short address: name · street, district; no postcode or country', function (assert) {
        assert.strictEqual(shortAddress({ name: 'ร้าน 1', street1: 'ถ.รังสิต-นครนายก 12110', district: 'ธัญบุรี', country: 'TH' }), 'ร้าน 1 · ถ.รังสิต-นครนายก, ธัญบุรี');
        assert.strictEqual(shortAddress({ name: 'Warehouse WH12', city: 'Lat Krabang' }), 'Warehouse WH12 · Lat Krabang');
        assert.strictEqual(shortAddress({ street1: '99 Moo 4, Thailand' }), '99 Moo 4');
        assert.strictEqual(shortAddress({ address: 'Full address only' }), 'Full address only');
        assert.strictEqual(shortAddress(null), '');
    });

    test('GPS staleness: same rule as the server filter (older than the threshold)', function (assert) {
        const now = Date.parse('2026-12-02T12:00:00Z');
        assert.strictEqual(gpsStaleness({ updated_at: '2026-12-02T11:56:00Z' }, 300, now), null, '4 minutes: fresh');
        assert.deepEqual(gpsStaleness({ updated_at: '2026-12-02T11:50:00Z' }, 300, now), { seconds: 600, unit: 'minutes', count: 10 });
        assert.deepEqual(gpsStaleness({ updated_at: '2026-12-02T09:00:00Z' }, 300, now), { seconds: 10800, unit: 'hours', count: 3 });
        assert.strictEqual(gpsStaleness({ updated_at: '2026-12-02T11:50:00Z' }, 900, now), null, 'the company threshold applies');
        assert.strictEqual(gpsStaleness(null, 300, now), null);
        assert.strictEqual(gpsStaleness({ updated_at: null }, 300, now), null);
    });
});
