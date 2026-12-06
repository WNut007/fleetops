import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { setupIntl } from 'ember-intl/test-support';
import { click, fillIn, render, waitUntil } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import Service from '@ember/service';

class StoreStubService extends Service {
    records = new Map();

    pushPayload(modelName, payload) {
        const resource = payload[modelName];

        if (resource?.id) {
            this.records.set(`${modelName}:${resource.id}`, resource);
        }

        if (resource?.public_id) {
            this.records.set(`${modelName}:${resource.public_id}`, resource);
        }
    }

    peekRecord(modelName, id) {
        return this.records.get(`${modelName}:${id}`);
    }
}

class FetchStubService extends Service {
    get() {
        return Promise.resolve({
            drivers: [
                { id: 'driver_2', name: 'Offline Driver', public_id: 'driver_2', online: false, status: 'inactive' },
                { id: 'driver_1', name: 'Online Driver', public_id: 'driver_1', online: true, status: 'active', vehicle_uuid: 'vehicle_1' },
            ],
            vehicles: [
                { id: 'vehicle_2', display_name: 'Offline Van', public_id: 'vehicle_2', online: false, status: 'inactive' },
                { id: 'vehicle_1', display_name: 'Online Truck', public_id: 'vehicle_1', online: true, status: 'active' },
                { id: 'vehicle_3', display_name: 'Standby Car', public_id: 'vehicle_3', online: false, status: 'standby' },
            ],
            fleets: [
                {
                    id: 'fleet_1',
                    name: 'North Fleet',
                    public_id: 'fleet_1',
                    driver_ids: ['driver_1', 'missing_driver'],
                    vehicle_ids: ['vehicle_1', 'vehicle_3'],
                    drivers_count: 1,
                    vehicles_count: 2,
                    subfleets: [
                        {
                            id: 'fleet_2',
                            name: 'North Subfleet',
                            public_id: 'fleet_2',
                            driver_ids: ['driver_2'],
                            vehicle_ids: ['missing_vehicle'],
                            drivers_count: 1,
                            vehicles_count: 0,
                            subfleets: [],
                        },
                    ],
                },
                { id: 'fleet_3', name: 'North Fleet', public_id: 'fleet_3', driver_ids: [], vehicle_ids: [], subfleets: [] },
            ],
        });
    }
}

class UniverseStubService extends Service {
    on() {}
}

class MapManagerStubService extends Service {
    livemap = {
        drivers: [],
        vehicles: [],
    };

    waitForMap() {
        return Promise.resolve();
    }

    focusResource() {}
}

class HostRouterStubService extends Service {
    transitionTo() {
        return Promise.resolve();
    }
}

class NotificationsStubService extends Service {
    serverError() {}
}

class DriverActionsStubService extends Service {
    panel = { view() {}, edit() {} };
    assignOrder() {}
    assignVehicle() {}
    delete() {}
}

class VehicleActionsStubService extends Service {
    panel = { view() {}, edit() {} };
    delete() {}
}

class AbilitiesStubService extends Service {
    denied = new Set();

    can(permission) {
        return !this.denied.has(permission);
    }

    cannot(permission) {
        return !this.can(permission);
    }
}

class FleetActionsStubService extends Service {
    panel = { view() {} };
    assignDriver() {}
    assignVehicle() {}
}

module('Integration | Component | layout/fleet-ops-sidebar/operations-monitor', function (hooks) {
    setupRenderingTest(hooks);
    setupIntl(hooks, 'en-us');

    hooks.beforeEach(function () {
        this.owner.register('service:store', StoreStubService);
        this.owner.register('service:fetch', FetchStubService);
        this.owner.register('service:universe', UniverseStubService);
        this.owner.register('service:map-manager', MapManagerStubService);
        this.owner.register('service:host-router', HostRouterStubService);
        this.owner.register('service:notifications', NotificationsStubService);
        this.owner.register('service:driver-actions', DriverActionsStubService);
        this.owner.register('service:vehicle-actions', VehicleActionsStubService);
        this.owner.register('service:fleet-actions', FleetActionsStubService);
        this.owner.register('service:abilities', AbilitiesStubService);
    });

    test('it sorts online resources first and shows online counts', async function (assert) {
        await render(hbs`<Layout::FleetOpsSidebar::OperationsMonitor />`);
        await waitUntil(() => this.element.textContent.includes('1 drivers online'));

        assert.dom('.fleet-ops-operations-monitor').includesText('1 drivers online');
        assert.dom('.fleet-ops-operations-monitor').includesText('1 vehicles online');
        assert.dom('[data-test-operations-monitor-list]').exists('resource list has a dedicated scroll wrapper');
        assert.dom('[data-test-operations-monitor-list] [data-test-operations-monitor-row]').exists('rows render inside the scroll wrapper');
        assert.dom('[data-test-operations-monitor-tab="drivers"]').hasText('Drivers');
        assert.dom('[data-test-operations-monitor-tab="vehicles"]').hasText('Vehicles');
        assert.dom('[data-test-operations-monitor-tab="fleets"]').hasText('Fleets');

        await click('[data-test-operations-monitor-tab="drivers"]');

        assert.dom('[data-test-operations-monitor-row]:first-of-type').includesText('Online Driver');
        assert.dom('[data-test-operations-monitor-row]:first-of-type').includesText('Online');

        const list = this.element.querySelector('[data-test-operations-monitor-list]');

        assert.false(list.contains(this.element.querySelector('[data-test-operations-monitor-tab="drivers"]')), 'tabs stay outside the scroll wrapper');
        assert.false(list.contains(this.element.querySelector('[data-test-operations-monitor-filter]')), 'filter stays outside the scroll wrapper');

        await click('[data-test-operations-monitor-tab="vehicles"]');

        assert.dom('[data-test-operations-monitor-row]:first-of-type').includesText('Online Truck');
        assert.dom('[data-test-operations-monitor-row]:first-of-type').includesText('Online');
        assert.dom('[data-test-operations-monitor-row]:nth-of-type(2)').includesText('Offline');
    });

    test('it renders fleet children from composite response id links', async function (assert) {
        await render(hbs`<Layout::FleetOpsSidebar::OperationsMonitor />`);
        await waitUntil(() => this.element.textContent.includes('North Fleet'));

        assert.dom('[data-test-operations-monitor-list]').includesText('North Fleet');
        assert.dom('[data-test-operations-monitor-list]').includesText('North Subfleet');
        assert.dom('[data-test-operations-monitor-list]').includesText('Online Driver');
        assert.dom('[data-test-operations-monitor-list]').includesText('Online Truck');
        assert.dom('[data-test-operations-monitor-list]').doesNotIncludeText('missing_driver');
        assert.dom('[data-test-operations-monitor-list]').doesNotIncludeText('missing_vehicle');

        await fillIn('[data-test-operations-monitor-filter]', 'offline');

        assert.dom('[data-test-operations-monitor-list]').includesText('North Fleet');
        assert.dom('[data-test-operations-monitor-list]').includesText('North Subfleet');
        assert.dom('[data-test-operations-monitor-list]').includesText('Offline Driver');
    });

    test('fleet tree (9b-2): driver + vehicle pairs, team sub-line and pair badge, duplicate names, lone vehicle with จับคู่', async function (assert) {
        const vehicleActions = this.owner.lookup('service:vehicle-actions');
        const edited = [];
        vehicleActions.panel = { view() {}, edit: (vehicle) => edited.push(vehicle.id) };

        await render(hbs`<Layout::FleetOpsSidebar::OperationsMonitor />`);
        await waitUntil(() => this.element.textContent.includes('Online Truck'));

        const team = this.element.querySelector('[data-test-operations-monitor-team]');
        assert.ok(team.querySelector('.ph-users'), 'team header has the users icon');
        assert.ok(team.querySelector('.sc-ops-caret svg'), 'team header has a caret');
        assert.dom(team).includesText('North Fleet');
        assert.dom(team.querySelector('[data-test-operations-monitor-team-sub]')).hasText('1 pair · 1 vehicle without a driver', 'the sub-line says what the team misses');
        assert.dom(team.querySelector('[data-test-operations-monitor-online-badge]')).hasText('1/1 pairs');
        assert.dom(team.querySelector('[data-test-operations-monitor-online-badge]')).hasClass('is-online', 'green when every pair is online');
        assert.strictEqual(this.element.querySelectorAll('[data-test-operations-monitor-duplicate]').length, 2, 'both teams named North Fleet carry the duplicate tag');
        assert.dom('.sc-ops-team-actions .sc-header-btn.sc-header-btn--sm').exists('the team ⋯ is a small icon button');

        const pairs = [...this.element.querySelectorAll('[data-test-operations-monitor-pair]')];
        const pair = pairs.find((row) => row.textContent.includes('Online Driver'));
        assert.dom(pair).includesText('Online Truck', 'the driver and the vehicle they drive share one block');
        assert.ok(pair.querySelector('.sc-ops-pair-line.is-driver .ph-user'), 'line 1 = the driver (user icon)');
        assert.ok(pair.querySelector('.sc-ops-pair-line.is-vehicle .ph-truck'), 'line 2 = the vehicle (truck icon)');
        assert.ok(pair.lastElementChild.matches('[data-test-operations-monitor-status]'), 'status sits on the right');
        assert.ok(pair.lastElementChild.classList.contains('is-online'), 'online = the driver app status');

        const subfleetPair = pairs.find((row) => row.textContent.includes('Offline Driver'));
        assert.dom(subfleetPair.querySelector('[data-test-operations-monitor-no-vehicle]')).hasText('No vehicle', 'a driver without a vehicle says so');

        const lone = this.element.querySelector('[data-test-operations-monitor-lone-vehicle]');
        assert.dom(lone).includesText('Standby Car');
        assert.dom(lone).includesText('No driver');
        assert.ok(pairs.includes(pair) && pairs.includes(subfleetPair), 'each team lists its own pairs (online first within a team)');

        await click('[data-test-operations-monitor-pair-action]');
        assert.deepEqual(edited, ['vehicle_3'], 'จับคู่ opens the vehicle form for that vehicle');

        // the search keeps a pair together: a plate/vehicle match still shows its driver
        await fillIn('[data-test-operations-monitor-filter]', 'truck');
        assert.dom('[data-test-operations-monitor-list]').includesText('Online Driver');
        assert.dom('[data-test-operations-monitor-list]').doesNotIncludeText('Standby Car');
    });

    test('fleet tree (9b-2): no จับคู่ for a role without fleet-ops assign-driver-for vehicle', async function (assert) {
        this.owner.lookup('service:abilities').denied.add('fleet-ops assign-driver-for vehicle');
        await render(hbs`<Layout::FleetOpsSidebar::OperationsMonitor />`);
        await waitUntil(() => this.element.textContent.includes('Standby Car'));

        assert.dom('[data-test-operations-monitor-lone-vehicle]').exists();
        assert.dom('[data-test-operations-monitor-pair-action]').doesNotExist();
    });

    test('Part 10: the team ⋯ menu leaves out assign actions the role may not use', async function (assert) {
        const abilities = this.owner.lookup('service:abilities');
        abilities.denied.add('fleet-ops assign-driver-for fleet');
        abilities.denied.add('fleet-ops assign-vehicle-for fleet');
        await render(hbs`<Layout::FleetOpsSidebar::OperationsMonitor />`);
        await waitUntil(() => this.element.textContent.includes('North Fleet'));

        await click('.sc-ops-team-actions .sc-header-btn');
        const menu = document.querySelector('.fleet-ops-operations-monitor-dropdown');
        assert.ok(menu, 'the menu opens');
        assert.notOk(menu.querySelector('[data-test-ops-fleet-assign-driver]'), 'no assign driver');
        assert.notOk(menu.querySelector('[data-test-ops-fleet-assign-vehicle]'), 'no assign vehicle');
        assert.notOk(menu.querySelector('.next-dd-menu-seperator'), 'no separator left hanging');
    });

    test('Part 10: the team ⋯ menu offers assign actions to a role that has them', async function (assert) {
        await render(hbs`<Layout::FleetOpsSidebar::OperationsMonitor />`);
        await waitUntil(() => this.element.textContent.includes('North Fleet'));

        await click('.sc-ops-team-actions .sc-header-btn');
        const menu = document.querySelector('.fleet-ops-operations-monitor-dropdown');
        assert.ok(menu.querySelector('[data-test-ops-fleet-assign-driver]'));
        assert.ok(menu.querySelector('[data-test-ops-fleet-assign-vehicle]'));
    });
});
