import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, fillIn, click, triggerKeyEvent, waitUntil } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { setupIntl } from 'ember-intl/test-support';
import Service from '@ember/service';
import { tracked } from '@glimmer/tracking';

const RESULTS = {
    vehicles: [{ id: 'vehicle_1', uuid: 'v-1', name: 'Isuzu NLR #007', plate: '9ปณ 5522', code: 'TRK-007', online: true, speed: 42, location: [13.6, 100.7] }],
    drivers: [{ id: 'driver_1', uuid: 'd-1', name: 'สมชาย ศักดิ์สิทธิ์', phone: '+66822590011', online: false, location: [13.7, 100.5] }],
    orders: [
        { id: 'order_1', uuid: 'o-1', tracking: 'DSV9363500500TH', internal: 'DC173869', status: 'dispatched', driver_uuid: 'd-1', vehicle: { uuid: 'v-1', plate: '9ปณ 5522' }, stops: [] },
    ],
    places: [],
};

module('Integration | Component | map/search', function (hooks) {
    setupRenderingTest(hooks);
    setupIntl(hooks, 'en-us');

    hooks.beforeEach(function () {
        const calls = (this.calls = { fetch: [], focus: [], filter: [] });

        class LiveMapStub {
            @tracked vehicleFilter = 'all';
            @tracked searchRoute = null;
            vehicles = [{ online: true, speed: 40 }, { online: true, speed: 0 }, { online: false, speed: 0 }, { online: false }];
            focusSearchResult(kind, record) {
                calls.focus.push([kind, record.id]);
            }
            setVehicleFilter(key) {
                calls.filter.push(key);
                this.vehicleFilter = key;
            }
        }
        const livemap = (this.livemap = new LiveMapStub());

        this.owner.register(
            'service:fetch',
            class extends Service {
                get(url, params) {
                    calls.fetch.push([url, params]);
                    return Promise.resolve(RESULTS);
                }
            }
        );
        this.owner.register(
            'service:map-manager',
            class extends Service {
                livemap = livemap;
            }
        );
        this.owner.register(
            'service:order-list-overlay',
            class extends Service {
                isOpen = false;
                width = 400;
            }
        );
    });

    test('searches the server, groups and highlights the results, opens one with the keyboard', async function (assert) {
        await render(hbs`<Map::Search />`);
        assert.dom('[data-test-live-map-search] input').hasAttribute('placeholder', 'Order no. · plate · vehicle code · driver · place');

        await fillIn('[data-test-live-map-search] input', 'D');
        assert.dom('.sc-lm-results-empty').hasText('Type at least 2 characters', 'one character does not search');

        await fillIn('[data-test-live-map-search] input', 'DSV');
        await waitUntil(() => document.querySelector('[data-test-live-map-search-result]'));
        assert.deepEqual(this.calls.fetch, [['fleet-ops/live/search', { query: 'DSV', limit: 5 }]], 'one debounced request');

        assert.deepEqual(
            [...document.querySelectorAll('.sc-lm-results-group')].map((el) => el.textContent.trim()),
            ['Vehicles', 'Drivers', 'Orders'],
            'groups in order, empty ones left out'
        );
        assert.dom('[data-test-live-map-search-result="orders"] mark').hasText('DSV', 'the match is highlighted');
        assert.dom('[data-test-live-map-search-result="vehicles"] .sc-lm-result-status').hasText('Moving');
        assert.dom('[data-test-live-map-search-result="vehicles"] .sc-lm-result-status').hasClass('is-moving');
        assert.dom('[data-test-live-map-search-result="drivers"] .sc-lm-result-status').hasText('Offline');

        await triggerKeyEvent('[data-test-live-map-search] input', 'keydown', 'ArrowDown');
        await triggerKeyEvent('[data-test-live-map-search] input', 'keydown', 'ArrowDown');
        assert.dom('[data-test-live-map-search-result="orders"]').hasClass('is-active');
        await triggerKeyEvent('[data-test-live-map-search] input', 'keydown', 'Enter');
        assert.deepEqual(this.calls.focus, [['orders', 'order_1']], 'Enter opens the active result on the map');
        assert.dom('.sc-lm-results').doesNotExist('the dropdown closes');
    });

    test('Escape closes the dropdown; a click picks a result', async function (assert) {
        await render(hbs`<Map::Search />`);
        await fillIn('[data-test-live-map-search] input', 'สมชาย');
        await waitUntil(() => document.querySelector('[data-test-live-map-search-result]'));
        await triggerKeyEvent('[data-test-live-map-search] input', 'keydown', 'Escape');
        assert.dom('.sc-lm-results').doesNotExist();

        await fillIn('[data-test-live-map-search] input', 'สมชาย ');
        await waitUntil(() => document.querySelector('[data-test-live-map-search-result]'));
        await click('[data-test-live-map-search-result="drivers"]');
        assert.deepEqual(this.calls.focus, [['drivers', 'driver_1']]);
    });

    test('a place without a map position says so and does not repeat its name as the address', async function (assert) {
        const calls = this.calls;
        this.owner.register(
            'service:fetch',
            class extends Service {
                get(url, params) {
                    calls.fetch.push([url, params]);
                    return Promise.resolve({
                        vehicles: [],
                        drivers: [],
                        orders: [],
                        places: [
                            { id: 'place_1', uuid: 'p-1', name: 'QA ร้าน 1', address: 'QA ร้าน 1 - 10 ถนนรังสิต', location: [14.0, 100.6] },
                            { id: 'place_2', uuid: 'p-2', name: 'QA ร้าน 2 - 20 ถนนพหลโยธิน', address: 'QA ร้าน 2 - 20 ถนนพหลโยธิน', location: null },
                        ],
                    });
                }
            }
        );
        await render(hbs`<Map::Search />`);
        await fillIn('[data-test-live-map-search] input', 'QA ร้าน');
        await waitUntil(() => document.querySelector('[data-test-live-map-search-result]'));

        const [first, second] = document.querySelectorAll('[data-test-live-map-search-result="places"]');
        assert.dom('.sc-lm-result-sub', first).hasText('QA ร้าน 1 - 10 ถนนรังสิต');
        assert.dom('.sc-lm-result-note', first).doesNotExist();
        assert.dom('.sc-lm-result-sub', second).doesNotExist('the one-line address is the name already');
        assert.dom('.sc-lm-result-note', second).hasText('No position on the map');
    });

    test('status chips count the vehicles on the map and set the filter', async function (assert) {
        await render(hbs`<Map::Search />`);
        const chip = (key) => `[data-test-live-map-filter-chip="${key}"]`;
        assert.dom(chip('all')).hasText('All 4');
        assert.dom(chip('moving')).hasText('Moving 1');
        assert.dom(chip('parked')).hasText('Parked 1');
        assert.dom(chip('offline')).hasText('Offline 2');
        assert.dom(chip('all')).hasAttribute('aria-pressed', 'true');

        await click(chip('parked'));

        assert.deepEqual(this.calls.filter, ['parked']);
        assert.dom(chip('parked')).hasClass('is-selected');
        assert.dom(chip('all')).hasAttribute('aria-pressed', 'false');
        assert.dom('[data-test-live-map-layers]').hasText('Layers');
    });

    test('"/" focuses the box, but not while typing in another field', async function (assert) {
        await render(hbs`<input id="other" /><Map::Search />`);
        await triggerKeyEvent(document, 'keydown', '/');
        assert.strictEqual(document.activeElement, document.querySelector('[data-test-live-map-search] input'));

        document.querySelector('#other').focus();
        await triggerKeyEvent('#other', 'keydown', '/');
        assert.strictEqual(document.activeElement, document.querySelector('#other'));
    });
});
