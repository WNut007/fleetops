import Application from '@ember/application';

import config from 'dummy/config/environment';
import { initialize } from '@fleetbase/fleetops-engine/initializers/load-leaflet-assets';
import { module, test } from 'qunit';
import Resolver from 'ember-resolver';
import { run } from '@ember/runloop';
import { waitUntil } from '@ember/test-helpers';

module('Unit | Initializer | load-leaflet-assets', function (hooks) {
    hooks.beforeEach(function () {
        this.originalL = window.L;
        this.originalLeaflet = window.leaflet;
        this.originalFleetopsLeafletPluginsLoaded = window.fleetopsLeafletPluginsLoaded;

        this.TestApplication = class TestApplication extends Application {
            modulePrefix = config.modulePrefix;
            podModulePrefix = config.podModulePrefix;
            Resolver = Resolver;
        };

        this.TestApplication.initializer({
            name: 'initializer under test',
            initialize,
        });

        this.application = this.TestApplication.create({
            autoboot: false,
        });
    });

    hooks.afterEach(function () {
        window.L = this.originalL;
        window.leaflet = this.originalLeaflet;
        window.fleetopsLeafletPluginsLoaded = this.originalFleetopsLeafletPluginsLoaded;
        run(this.application, 'destroy');
    });

    // The Draw edit-namespace guard itself is covered in tests/unit/utils/leaflet-draw-namespace-guard-test.js.
    // A bare `window.L = {}` here would make the loader inject the real plugin scripts into the test page,
    // which then crash once afterEach restores window.L; a Leaflet that already has its plugins does not.
    test('it marks the Leaflet plugins ready once Leaflet is present, without loading scripts', async function (assert) {
        const scriptsBefore = document.querySelectorAll('script[src*="engines-dist/leaflet"]').length;
        // Bounds: the leaflet-intersects-polyfill initializer from an earlier test may still be polling for window.L.
        window.L = { Edit: { Marker: {}, Poly: {} }, Control: { Draw: {} }, Map: { ContextMenu: {} }, Bounds: function Bounds() {} };
        window.leaflet = undefined;
        window.fleetopsLeafletPluginsLoaded = undefined;

        await this.application.boot();

        // The initializer polls for Leaflet every 100 ms.
        await waitUntil(() => window.fleetopsLeafletPluginsLoaded === true, { timeout: 2000 });
        assert.true(window.fleetopsLeafletPluginsLoaded);
        assert.strictEqual(window.leaflet, window.L, 'both globals point at the same Leaflet');
        assert.strictEqual(document.querySelectorAll('script[src*="engines-dist/leaflet"]').length, scriptsBefore, 'no plugin script injected');
    });
});
