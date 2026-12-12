import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';
import { setOwner } from '@ember/application';
import OrchestratorWorkbenchComponent from 'dummy/components/orchestrator-workbench';
import TrackedIdSet from '@fleetbase/fleetops-engine/utils/tracked-id-set';

module('Unit | Component | orchestrator-workbench', function (hooks) {
    setupTest(hooks);

    hooks.beforeEach(function () {
        const context = this;
        this.responses = {
            'fleet-ops/orchestrator/orders': { orders: [] },
            'fleet-ops/orchestrator/engines': {
                engines: [
                    { id: 'greedy', name: 'Greedy (built-in)' },
                    { id: 'vroom', name: 'VROOM' },
                ],
            },
            'fleet-ops/settings/orchestrator-settings': { allocation_engine: 'vroom' },
            'fleet-ops/settings/orchestrator-card-fields': { settings: null },
        };
        this.posts = [];
        this.gets = [];
        this.confirms = [];
        this.runResult = { assignments: [], unassigned: [] };
        this.warnings = [];

        this.owner.register(
            'service:fetch',
            class extends Service {
                get(url, params) {
                    context.gets.push({ url, params });
                    const response = context.responses[url];
                    return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
                }

                post(url, payload) {
                    context.posts.push({ url, payload });
                    return Promise.resolve(context.runResult);
                }
            }
        );
        this.owner.register(
            'service:store',
            class extends Service {
                query() {
                    return Promise.resolve({ toArray: () => [] });
                }
            }
        );
        this.owner.register(
            'service:location',
            class extends Service {
                getLatitude() {
                    return null;
                }

                getLongitude() {
                    return null;
                }

                getUserLocation() {
                    return new Promise(() => {});
                }
            }
        );
        this.owner.register(
            'service:notifications',
            class extends Service {
                warning(message) {
                    context.warnings.push(message);
                }

                success() {}

                serverError(error) {
                    throw error;
                }
            }
        );
        this.owner.register(
            'service:modalsManager',
            class extends Service {
                confirm(options) {
                    context.confirms.push(options);
                }
            }
        );
        this.owner.register(
            'service:intl',
            class extends Service {
                t(key) {
                    return key;
                }
            }
        );

        this.createWorkbench = async () => {
            // Built without the constructor (which needs the component manager
            // and boots the map); the services are the stubs registered above.
            const lookup = (name) => ({ value: this.owner.lookup(`service:${name}`) });
            const workbench = Object.create(OrchestratorWorkbenchComponent.prototype, {
                args: { value: {} },
                fetch: lookup('fetch'),
                notifications: lookup('notifications'),
                intl: lookup('intl'),
                modalsManager: lookup('modalsManager'),
                _clearRoutingControls: { value: () => {} },
                _drawRoutingControls: { value: () => {} },
                // plain class fields the constructor would set
                selectedOrderIds: { value: new TrackedIdSet() },
                selectedVehicleIds: { value: new TrackedIdSet() },
                selectedDriverIds: { value: new TrackedIdSet() },
                _orderIndex: { value: new Map() },
            });
            setOwner(workbench, this.owner);
            await workbench.loadEngines.perform();
            return workbench;
        };
    });

    test('it starts new phases with the engine selected in orchestrator settings', async function (assert) {
        const workbench = await this.createWorkbench();

        assert.strictEqual(workbench.defaultEngine, 'vroom');
        assert.deepEqual(
            workbench.availableEngines.map((engine) => engine.id),
            ['greedy', 'vroom']
        );
    });

    test('it leaves the default engine unset when the settings cannot be loaded', async function (assert) {
        this.responses['fleet-ops/settings/orchestrator-settings'] = new Error('forbidden');

        const workbench = await this.createWorkbench();

        assert.strictEqual(workbench.defaultEngine, null);
    });

    test('a phase without an engine lets the server use the configured engine', async function (assert) {
        const workbench = await this.createWorkbench();

        assert.strictEqual(workbench._legacyPhase().engine, null);

        await workbench._runSinglePhase.perform({ mode: 'allocate' });

        assert.strictEqual(this.posts[0].url, 'fleet-ops/orchestrator/run');
        assert.strictEqual(this.posts[0].payload.options.engine, null);
    });

    test('it surfaces the fallback warning and the route totals the server reports', async function (assert) {
        this.runResult = {
            assignments: [{ order_id: 'order_one', vehicle_id: 'vehicle_one', sequence: 1, arrival: 1778918400, route_distance: 4200, route_duration: 900 }],
            unassigned: [],
            summary: { engine: 'greedy', requested_engine: 'vroom', fallback_reason: 'VROOM returned an error: HTTP 401' },
            warning: 'The "greedy" engine was used instead of "vroom": VROOM returned an error: HTTP 401',
        };
        const workbench = await this.createWorkbench();

        await workbench._runSinglePhase.perform({ mode: 'assign_vehicles', engine: 'vroom' });

        assert.strictEqual(this.posts[0].payload.options.engine, 'vroom');
        assert.deepEqual(this.warnings, [this.runResult.warning]);
        assert.strictEqual(workbench.orchestratorRunMessage, this.runResult.warning);
        assert.deepEqual(workbench.routeSummaries, { vehicle_one: { duration: 900, distance: 4200 } });
    });

    test('a plan from the fallback engine asks before it is committed; a normal plan commits straight away', async function (assert) {
        this.runResult = {
            assignments: [{ order_id: 'order_one', vehicle_id: 'vehicle_one', sequence: 1, plan_date: '2026-12-14' }],
            unassigned: ['order_two'],
            summary: {
                engine: 'greedy',
                requested_engine: 'vroom',
                fallback_reason: 'timeout',
                unassigned_reasons: [{ order_id: 'order_two', reason: 'capacity', text: 'too heavy' }],
            },
        };
        const workbench = await this.createWorkbench();
        Object.defineProperty(workbench, 'loadData', { value: { perform: () => Promise.resolve() } });

        await workbench._runSinglePhase.perform({ mode: 'assign_vehicles', engine: 'vroom' });
        assert.deepEqual(workbench.fallbackPlan, { engine: 'greedy', requestedEngine: 'vroom', reason: 'timeout' });
        assert.deepEqual(workbench.unassignedReasons, this.runResult.summary.unassigned_reasons);

        workbench.requestCommit();
        assert.strictEqual(this.confirms.length, 1, 'asks first');
        assert.strictEqual(this.confirms[0].title, 'orchestrator.fallback-confirm-title');
        assert.strictEqual(this.posts.length, 1, 'nothing committed yet');

        this.runResult = { committed: ['order_one'] };
        await new Promise((resolve) => {
            this.confirms[0].confirm({ done: () => {} });
            setTimeout(resolve, 0);
        });
        await workbench.commitPlan.last;
        assert.strictEqual(this.posts[1].url, 'fleet-ops/orchestrator/commit');
        assert.strictEqual(this.posts[1].payload.assignments[0].plan_date, '2026-12-14', 'the plan day goes to the manifest');
        assert.strictEqual(workbench.fallbackPlan, null);

        // a normal plan: no question
        this.runResult = { assignments: [{ order_id: 'order_three', vehicle_id: 'vehicle_one', sequence: 1 }], unassigned: [], summary: { engine: 'vroom' } };
        await workbench._runSinglePhase.perform({ mode: 'assign_vehicles', engine: 'vroom' });
        this.runResult = { committed: ['order_three'] };
        await workbench.requestCommit();
        assert.strictEqual(this.confirms.length, 1);
        assert.strictEqual(this.posts[3].url, 'fleet-ops/orchestrator/commit');
    });

    test('auto-commit phases stop at a fallback plan', async function (assert) {
        this.runResult = {
            assignments: [{ order_id: 'order_one', vehicle_id: 'vehicle_one', sequence: 1 }],
            unassigned: [],
            summary: { engine: 'greedy', requested_engine: 'vroom' },
        };
        const workbench = await this.createWorkbench();

        await workbench._executePhases.perform([
            { mode: 'assign_vehicles', engine: 'vroom', autoCommit: true },
            { mode: 'assign_drivers', autoCommit: true },
        ]);

        assert.deepEqual(
            this.posts.map((post) => post.url),
            ['fleet-ops/orchestrator/run'],
            'no commit, no second phase'
        );
        assert.deepEqual(this.warnings, ['orchestrator.fallback-auto-commit-paused']);
    });

    test('with orders ticked, a run uses exactly the selection (no id lookup)', async function (assert) {
        const workbench = await this.createWorkbench();
        workbench.selectedOrderIds.add('order_a');
        workbench.selectedOrderIds.add('order_b');

        workbench.requestRun();
        await workbench.runOrchestration.last;

        assert.strictEqual(this.confirms.length, 0, 'no confirm for a selection');
        assert.deepEqual(this.posts[0].payload.order_ids, ['order_a', 'order_b']);
        assert.false(
            this.gets.some((g) => g.params?.ids_only),
            'no server id lookup'
        );
    });

    test('with nothing ticked, the run asks first and then runs on every order matching the filters', async function (assert) {
        this.responses['fleet-ops/orchestrator/orders'] = { ids: ['order_1', 'order_2', 'order_3'], total: 3, capped: false };
        const workbench = await this.createWorkbench();
        workbench.ordersTotal = 1658;
        workbench.orderQuery = { q: 'bkk', filter: 'urgent', country: null, type: null, status: null, date: null };

        workbench.requestRun();
        assert.strictEqual(this.confirms.length, 1, 'a confirm is shown');
        assert.strictEqual(this.confirms[0].title, 'orchestrator.run-all-confirm');
        assert.strictEqual(this.posts.length, 0, 'nothing runs before the confirm');

        this.confirms[0].confirm({ done() {} });
        await workbench.runOrchestration.last;

        const lookup = this.gets.find((g) => g.params?.ids_only);
        assert.ok(lookup, 'the ids come from the server');
        assert.strictEqual(lookup.params.q, 'bkk');
        assert.strictEqual(lookup.params.filter, 'urgent');
        assert.deepEqual(this.posts[0].payload.order_ids, ['order_1', 'order_2', 'order_3']);
    });

    test('the run button names the selection count', async function (assert) {
        const workbench = await this.createWorkbench();
        assert.strictEqual(workbench.runButtonText, 'orchestrator.run-orchestration');
        workbench.selectedOrderIds.add('order_a');
        assert.strictEqual(workbench.runButtonText, 'orchestrator.run-selected');
    });
});
