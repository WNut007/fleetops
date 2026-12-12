import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';

module('Unit | Controller | settings/orchestrator', function (hooks) {
    setupTest(hooks);

    hooks.beforeEach(function () {
        const context = this;
        this.responses = {
            'fleet-ops/settings/orchestrator-settings': {
                max_driving_seconds_per_day: 21600,
                default_shift_start: '07:00',
                depot: { uuid: 'place-uuid', public_id: 'place_depot', name: 'Depot', address: 'Bang Phli' },
                depot_place_uuid: 'place-uuid',
            },
            'fleet-ops/orchestrator/engines': {
                engines: [
                    { id: 'greedy', name: 'Greedy (built-in)' },
                    { id: 'vroom', name: 'VROOM' },
                ],
            },
        };

        this.owner.register(
            'service:fetch',
            class extends Service {
                get(url) {
                    const response = context.responses[url];
                    return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
                }
            }
        );
        this.owner.register(
            'service:notifications',
            class extends Service {
                serverError(error) {
                    throw error;
                }
            }
        );
        this.owner.register(
            'service:orchestration-engine',
            class extends Service {
                availableEngines = [{ id: 'vroom', name: 'VROOM' }];
            }
        );
    });

    test('it offers the engines the server can run and defaults to greedy', async function (assert) {
        const controller = this.owner.lookup('controller:settings/orchestrator');

        await controller.loadSettings.perform();

        assert.strictEqual(controller.allocationEngine, 'greedy');
        assert.strictEqual(controller.maxDrivingSecondsPerDay, 21600);
        assert.strictEqual(controller.maxContinuousDrivingSeconds, 14400, 'blank: the 4 h default');
        assert.strictEqual(controller.drivingBreakSeconds, 1800);
        assert.strictEqual(controller.defaultShiftStart, '07:00');
        assert.strictEqual(controller.defaultShiftEnd, '18:00');
        assert.strictEqual(controller.depotPlace.name, 'Depot');
        assert.strictEqual(controller.payload.depot_place_uuid, 'place-uuid');
        assert.deepEqual(
            controller.engineOptions.map((engine) => engine.id),
            ['greedy', 'vroom']
        );
    });

    test('it shows the saved engine and falls back to the frontend registry when engines cannot be listed', async function (assert) {
        this.responses['fleet-ops/settings/orchestrator-settings'] = { allocation_engine: 'vroom' };
        this.responses['fleet-ops/orchestrator/engines'] = new Error('unavailable');
        const controller = this.owner.lookup('controller:settings/orchestrator');

        await controller.loadSettings.perform();

        assert.strictEqual(controller.allocationEngine, 'vroom');
        assert.deepEqual(controller.engineOptions, [{ id: 'vroom', name: 'VROOM' }]);
    });

    test('time inputs keep only HH:MM and the depot can be picked and cleared', function (assert) {
        const controller = this.owner.lookup('controller:settings/orchestrator');

        controller.setTime('defaultShiftStart', { target: { value: '06:30' } });
        controller.setTime('defaultShiftEnd', { target: { value: '' } });
        assert.strictEqual(controller.defaultShiftStart, '06:30');
        assert.strictEqual(controller.defaultShiftEnd, '18:00');

        controller.selectDepot({ id: 'place_x', uuid: 'uuid-x', name: 'Hub' });
        assert.strictEqual(controller.payload.depot_place_uuid, 'uuid-x');
        controller.clearDepot();
        assert.strictEqual(controller.payload.depot_place_uuid, null);
        assert.notOk('max_travel_time_seconds' in controller.payload);
    });
});
