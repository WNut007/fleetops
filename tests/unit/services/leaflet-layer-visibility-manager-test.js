import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';

function fakeMap() {
    const panes = {};
    return {
        getPane: (name) => panes[name],
        createPane: (name) => (panes[name] = { style: {} }),
    };
}

function fakeLayer() {
    return { options: {}, on() {}, getElement: () => null };
}

module('Unit | Service | leaflet-layer-visibility-manager', function (hooks) {
    setupTest(hooks);

    test('it exists', function (assert) {
        let service = this.owner.lookup('service:leaflet-layer-visibility-manager');
        assert.ok(service);
    });

    test('reset forgets every layer registered for the previous map', function (assert) {
        const service = this.owner.lookup('service:leaflet-layer-visibility-manager');
        const mapManager = this.owner.lookup('service:leaflet-map-manager');
        mapManager.setMap(fakeMap());

        service.registerLayer('drivers', fakeLayer(), { id: 'd1' });
        service.registerLayer('drivers', fakeLayer(), { id: 'd2' });
        service.registerLayer('zones', fakeLayer(), { id: 'z1' });
        assert.strictEqual(service.layerCount, 3, 'layers are registered');
        assert.ok(service.getLayerById('drivers', 'd1'), 'layer is found by id');

        service.reset();

        assert.strictEqual(service.layerCount, 0, 'no layers remain after reset');
        assert.strictEqual(service.getLayerById('drivers', 'd1'), null, 'id index is cleared');

        // A new map visit registers only its own layers, not on top of the old ones
        mapManager.setMap(fakeMap());
        service.registerLayer('drivers', fakeLayer(), { id: 'd1' });
        assert.strictEqual(service.layerCount, 1, 'only the new map layer is registered');
    });
});
