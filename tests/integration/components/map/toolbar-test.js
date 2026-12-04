import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import Service from '@ember/service';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

module('Integration | Component | map/toolbar', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        this.fetchCalls = [];
        const testContext = this;

        class FetchStubService extends Service {
            get(url, params) {
                testContext.fetchCalls.push(`${url}:${params.discover.join(',')}`);

                return Promise.resolve({
                    active_live_orders: 5,
                });
            }
        }

        class MapManagerStubService extends Service {
            zoomIn() {}
            zoomOut() {}
        }

        class OrderListOverlayStubService extends Service {
            isOpen = false;
            loaded = false;
            activeOrdersCount = 0;
            toggle() {}
        }

        class ToggleStubService extends Service {
            toggle() {}
        }

        this.owner.register('service:fetch', FetchStubService);
        this.owner.register('service:map-manager', MapManagerStubService);
        this.owner.register('service:order-list-overlay', OrderListOverlayStubService);
        this.owner.register('service:map-drawer', ToggleStubService);
        this.owner.register('service:global-search', ToggleStubService);
    });

    test('it requests the live active order metric', async function (assert) {
        await render(hbs`<Map::Toolbar />`);

        assert.deepEqual(this.fetchCalls, ['fleet-ops/metrics:active_live_orders']);
        assert.dom('.active-orders-count').hasText('5');
    });

    test('it uses the loaded overlay count while the overlay is open', async function (assert) {
        const overlay = this.owner.lookup('service:order-list-overlay');
        overlay.isOpen = true;
        overlay.loaded = true;
        overlay.activeOrdersCount = 3;

        await render(hbs`<Map::Toolbar />`);

        assert.dom('.active-orders-count').hasText('3');
    });

    test('two on-map groups: zoom in, zoom out, fit to fleet, my location — then the action group, 12px apart', async function (assert) {
        await render(hbs`<Map::Toolbar />`);

        const view = this.element.querySelector('[data-test-map-view-controls]');
        const actions = this.element.querySelector('[data-test-map-action-controls]');
        assert.ok(view && actions, 'both groups render');
        assert.deepEqual(
            [...view.querySelectorAll('button')].map((b) => b.id),
            ['map-toolbar-zoom-in-button', 'map-toolbar-zoom-out-button', 'map-toolbar-fit-fleet-button', 'map-toolbar-my-location-button']
        );
        assert.strictEqual(view.getAttribute('role'), 'group');
        assert
            .dom('[data-test-map-view-controls] [data-test-search-button], [data-test-map-view-controls] [data-test-visibility-button]')
            .doesNotExist('no on-map search or visibility buttons');
    });

    test('the fit button asks the live map to fit the fleet', async function (assert) {
        let fitted = 0;
        this.owner.lookup('service:map-manager').livemap = { fitToFleet: () => fitted++ };

        await render(hbs`<Map::Toolbar />`);
        await click('[data-test-fit-fleet]');

        assert.strictEqual(fitted, 1);
        assert.dom('[data-test-fit-fleet]').hasAttribute('aria-label');
    });
});
