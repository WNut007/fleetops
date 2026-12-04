import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

module('Integration | Component | device/panel-header', function (hooks) {
    setupRenderingTest(hooks);

    test('it renders compact operational device identity', async function (assert) {
        this.set('resource', {
            displayName: 'BX-046',
            photo_url: 'https://example.test/device.png',
            connection_status: 'offline',
            provider: 'afaqy',
            type: 'gps',
            imei: '864022084024776',
            attached_to_name: 'CLD-06',
            last_online_at: new Date(2026, 5, 18, 15, 28),
        });

        await render(hbs`<Device::PanelHeader @resource={{this.resource}} />`);

        assert.dom().includesText('BX-046');
        assert.dom().includesText('Offline');
        assert.dom().includesText('18 Jun 2026 15:28');
        assert.dom().includesText('Afaqy');
        assert.dom().includesText('864022084024776');
        assert.dom().includesText('CLD-06');
        assert.dom('[data-test-drawer-header-tile] img').exists('the shared 56px tile holds the photo (part 9a.4)');
        // the type chip needs the fleet-ops option labels, which the test app does not load: provider, IMEI, vehicle, last online
        assert.dom('[data-test-drawer-header-meta] .sc-meta-chip').exists({ count: 4 });
    });

    test('it falls back when device values are missing', async function (assert) {
        this.set('resource', {
            serial_number: 'SN-100',
            is_online: true,
        });

        await render(hbs`<Device::PanelHeader @resource={{this.resource}} />`);

        assert.dom().includesText('SN-100');
        assert.dom().includesText('Online');
        assert.dom().includesText('No last online');
    });

    test('it prefers the telematics connection state over the raw online flag', async function (assert) {
        this.set('resource', {
            serial_number: 'SN-200',
            connection_status: 'recently_offline',
            online: true,
            is_online: true,
        });

        await render(hbs`<Device::PanelHeader @resource={{this.resource}} />`);

        assert.dom('[data-test-drawer-header-status]').hasText('Recently offline');
    });

    test('it renders safe fallbacks without a resource', async function (assert) {
        await render(hbs`<Device::PanelHeader />`);

        assert.dom('[data-test-drawer-header-title]').hasText('—');
        assert.dom().includesText('Offline');
        assert.dom().includesText('No last online');
    });
});
