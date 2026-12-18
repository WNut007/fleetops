import { module, test } from 'qunit';
import { StopInstallation, hasInstallationSteps, itemsForStop, serializeInstallations } from '@fleetbase/fleetops-engine/utils/order-installations';

const at = (values) => Object.assign(new StopInstallation(), values);

module('Unit | Utility | order-installations', function () {
    test('an order config has installation steps when its flow installs', function (assert) {
        assert.true(hasInstallationSteps({ flow: { a: { code: 'created' }, b: { code: 'installing' } } }));
        assert.true(hasInstallationSteps({ flow: { own: { code: 'fitting', require_crew: true } } }));
        assert.false(hasInstallationSteps({ flow: { a: { code: 'completed' } } }));
        assert.false(hasInstallationSteps(undefined));
    });

    test('each stop with the switch on is sent by its position, with its own items', function (assert) {
        const here = { name: 'TV', destination_uuid: 'place-b', meta: { quantity: 2 } };
        const unticked = { name: 'Cable', destination_uuid: 'place-b' };
        const elsewhere = { name: 'Fridge', destination_uuid: 'place-a' };
        const anywhere = { name: 'Bracket' };
        const order = {
            payload: {
                entities: [elsewhere, here, unticked, anywhere],
                waypoints: [
                    { type: 'pickup', place: { id: 'place-p' }, installation: at({}) },
                    { type: 'dropoff', place: { id: 'place-a' } },
                    {
                        type: 'dropoff',
                        place: { id: 'place-b' },
                        installation: at({
                            contractor: { id: 'vendor-1' },
                            crew: [{ name: 'A', role: 'lead', phone: '1' }],
                            excluded: [unticked],
                            scheduled_at: new Date('2026-12-24T02:00:00Z'),
                        }),
                    },
                ],
            },
        };

        assert.deepEqual(serializeInstallations(order), [
            {
                stop: 2,
                job_type: 'install',
                scheduled_at: '2026-12-24T02:00:00.000Z',
                contractor_vendor_uuid: 'vendor-1',
                notes: null,
                crew: [{ name: 'A', role: 'lead' }],
                items: [
                    { entity_index: 1, qty: 2 },
                    { entity_index: 3, qty: 1 },
                ],
            },
        ]);
    });

    test('a single route uses the drop-off, and an order without installation sends nothing', function (assert) {
        const payload = { dropoff: { id: 'place-d' }, waypoints: [], entities: [] };

        assert.strictEqual(serializeInstallations({ payload, dropoff_installation: at({ job_type: 'repair' }) })[0].stop, 'dropoff');
        assert.deepEqual(serializeInstallations({ payload }), []);
        assert.deepEqual(serializeInstallations(undefined), []);
    });

    test('items sent to a stop that is not saved yet are found by its position', function (assert) {
        const entity = { meta: { destination_key: 'stop-1' } };

        assert.deepEqual(itemsForStop({ payload: { entities: [entity] } }, {}, 1), [entity]);
        assert.deepEqual(itemsForStop({ payload: { entities: [entity] } }, {}, 2), []);
    });
});
