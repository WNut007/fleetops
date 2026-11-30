import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import { A } from '@ember/array';

module('Unit | Service | leaflet-contextmenu-manager', function (hooks) {
    setupTest(hooks);

    test('it exists', function (assert) {
        let service = this.owner.lookup('service:leaflet-contextmenu-manager');
        assert.ok(service);
    });

    test('it removes registered context menus', function (assert) {
        let service = this.owner.lookup('service:leaflet-contextmenu-manager');
        let removedItemCount = 0;
        let unboundCount = 0;

        const layer = {
            contextmenu: {
                removeAllItems() {
                    removedItemCount++;
                },
                addItem() {},
                enable() {},
            },
            bindContextMenu() {
                return this;
            },
            unbindContextMenu() {
                unboundCount++;
                return this;
            },
        };

        service.createContextMenu('service-area:SA_1', layer, A([{ text: 'Delete Service Area: Central' }]));

        assert.ok(service.getRegistry('service-area:SA_1'), 'context menu is registered');

        const removedRegistry = service.removeContextMenu('service-area:SA_1');

        assert.strictEqual(removedRegistry.layer, layer, 'removed registry is returned');
        assert.strictEqual(removedItemCount, 1, 'native menu items are cleared');
        assert.strictEqual(unboundCount, 1, 'context menu is unbound from the layer');
        assert.notOk(service.getRegistry('service-area:SA_1'), 'context menu registry is removed');
    });

    test('it removes the context menus of a released map in one update', function (assert) {
        const service = this.owner.lookup('service:leaflet-contextmenu-manager');
        const makeLayer = () => ({
            unbound: 0,
            bindContextMenu() {},
            unbindContextMenu() {
                this.unbound++;
            },
        });
        const oldMap = makeLayer();
        const oldDriver = makeLayer();
        const otherLayer = makeLayer();

        service.createContextMenu('map', oldMap, A([]));
        service.createContextMenu('driver:D_1', oldDriver, A([]));
        service.createContextMenu('order:O_1', otherLayer, A([]));

        const owned = new Set([oldDriver]);
        const removed = service.removeContextMenusWhere((layer) => layer === oldMap || owned.has(layer));

        assert.strictEqual(removed, 2, 'map and driver menus are removed');
        assert.notOk(service.getRegistry('map'));
        assert.notOk(service.getRegistry('driver:D_1'));
        assert.ok(service.getRegistry('order:O_1'), 'menus of other layers are kept');
        assert.strictEqual(oldDriver.unbound, 1, 'removed menus are unbound');
        assert.strictEqual(otherLayer.unbound, 0);
    });
});
