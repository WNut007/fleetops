import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { setupIntl } from 'ember-intl/test-support';
import Service from '@ember/service';
import { A } from '@ember/array';
import TrackedIdSet from '@fleetbase/fleetops-engine/utils/tracked-id-set';

// cc-review-1: the advanced filter's ประเภทออเดอร์ / สถานะ lists were built only from the orders in the current pool, so an
// empty pool showed "No results found". Types now come from the company's order configs, statuses from the full list.
const optionTexts = () => [...document.querySelectorAll('.ember-power-select-option')].map((o) => o.textContent.trim());

module('Integration | Component | orchestrator/order-pool advanced filter', function (hooks) {
    setupRenderingTest(hooks);
    setupIntl(hooks, 'en-us');

    hooks.beforeEach(function () {
        this.owner.unregister('service:store');
        this.owner.register(
            'service:store',
            class extends Service {
                findAll(modelName) {
                    return Promise.resolve(
                        modelName === 'order-config'
                            ? A([
                                  { key: 'transport', name: 'Transport' },
                                  { key: 'qa-multidrop', name: 'QA Multidrop' },
                              ])
                            : A([])
                    );
                }
            }
        );
        this.setProperties({ orders: [], query: {}, selected: new TrackedIdSet(), patches: [], noop() {} });
        this.set('onQueryChange', (patch) => this.patches.push(patch));
    });

    const TEMPLATE = hbs`
        <Orchestrator::OrderPool
            @orders={{this.orders}}
            @total={{0}}
            @query={{this.query}}
            @onQueryChange={{this.onQueryChange}}
            @selectedOrderIds={{this.selected}}
            @cardFields={{hash standard=(array) byConfig=(hash) meta=(array)}}
            @onToggleSelection={{this.noop}}
            @onClearSelection={{this.noop}}
            @onDragStart={{this.noop}}
            @onOpenImport={{this.noop}}
        />
    `;

    test('with an empty pool the type list shows the order configs by name', async function (assert) {
        await render(TEMPLATE);
        await click('[data-test-advanced-filters-toggle]');
        await click('[data-test-advanced-type] .ember-power-select-trigger, .ember-power-select-trigger[data-test-advanced-type]');

        assert.deepEqual(optionTexts(), ['QA Multidrop', 'Transport']);
    });

    test('with an empty pool the status list still has every status', async function (assert) {
        await render(TEMPLATE);
        await click('[data-test-advanced-filters-toggle]');
        await click('[data-test-advanced-status] .ember-power-select-trigger, .ember-power-select-trigger[data-test-advanced-status]');

        assert.strictEqual(optionTexts().length, 5, 'created, dispatched, started, completed, canceled');
    });

    test('picking a type filters by its key', async function (assert) {
        await render(TEMPLATE);
        await click('[data-test-advanced-filters-toggle]');
        await click('[data-test-advanced-type] .ember-power-select-trigger, .ember-power-select-trigger[data-test-advanced-type]');
        const option = [...document.querySelectorAll('.ember-power-select-option')].find((o) => o.textContent.trim() === 'Transport');
        await click(option);

        assert.ok(JSON.stringify(this.patches).includes('"transport"'), `the filter got the key: ${JSON.stringify(this.patches)}`);
    });
});
