import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import config from 'ember-get-config';
import Service from '@ember/service';
import ApplicationRoute from '@fleetbase/fleetops-engine/routes/application';

module('Unit | Route | application | settings on boot', function (hooks) {
    setupTest(hooks);

    hooks.beforeEach(function () {
        // ember-core reads config.API.host when its modules load; the dummy app has no API block.
        config.API = config.API ?? { host: 'http://localhost', namespace: 'int/v1' };
        // ember-engines' host router does not exist in the dummy app.
        this.owner.register('service:host-router', class extends Service {});
        // Engine routes are not resolvable from the dummy app by name; register the class directly.
        this.owner.register('route:fleetops-application', ApplicationRoute);
    });

    test('location, routing, tracking and map settings are requested together, not one after another', async function (assert) {
        const route = this.owner.lookup('route:fleetops-application');
        const started = [];
        const release = [];
        const pending = (name) => {
            started.push(name);
            return new Promise((resolve) => release.push(resolve));
        };
        const options = {};

        Object.defineProperty(route, 'abilities', { value: { cannot: () => false } });
        Object.defineProperty(route, 'location', { value: { getUserLocation: () => pending('location') } });
        Object.defineProperty(route, 'mapSettings', { value: { load: () => pending('map') } });
        Object.defineProperty(route, 'fetch', { value: { get: (url) => pending(url) } });
        Object.defineProperty(route, 'currentUser', { value: { setOption: (key, value) => (options[key] = value) } });

        const done = route.beforeModel();
        assert.deepEqual(started, ['location', 'fleet-ops/settings/routing-settings', 'fleet-ops/settings/tracking-settings', 'map'], 'all started before any answered');

        release.forEach((resolve, i) => resolve({ setting: i }));
        await done;
        assert.deepEqual(Object.keys(options).sort(), ['routing', 'tracking'], 'settings are stored as before');
    });
});
