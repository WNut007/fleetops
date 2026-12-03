import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { setupIntl } from 'ember-intl/test-support';

// The live map passes a driver model; the dashboard's Live Fleet widget passes the index payload as plain JSON.
const DRIVER = {
    name: 'Ada Driver',
    online: true,
    status: 'active',
    public_id: 'driver_public',
    phone: '+6590000000',
    vehicle_name: 'Van 7',
    speed: 42,
    heading: 90,
    assigned_orders_count: 3,
    updated_at: new Date().toISOString(),
    location: { type: 'Point', coordinates: [100.6068, 13.9126] },
    meta: { status_label: 'Active', current_order_reference: 'ORD-1' },
};

module('Integration | Component | map/marker-card/driver', function (hooks) {
    setupRenderingTest(hooks);
    setupIntl(hooks, 'en-us');

    test('online and moving: header, status, speed + heading, order, location, chips, footer', async function (assert) {
        const pressed = [];
        this.set('driver', DRIVER);
        this.set('close', () => pressed.push('close'));
        this.set('details', () => pressed.push('details'));

        await render(hbs`<Map::MarkerCard::Driver @driver={{this.driver}} @onClose={{this.close}} @onOpenDetails={{this.details}} />`);

        assert.dom('[data-test-driver-card]').hasClass('sc-vcard').hasAttribute('data-test-driver-card', 'moving');
        assert.dom('[data-test-driver-card-name]').hasText('Ada Driver');
        assert.dom('.sc-vcard-sub').containsText('driver_public').containsText('Active');
        assert.dom('.sc-vcard-avatar-dot').hasClass('is-online');
        assert.dom('[data-test-driver-card-speed]').containsText('42');
        assert.dom('[data-test-driver-card-heading]').containsText('90°');
        assert.dom('[data-test-driver-card-order]').containsText('ORD-1');
        assert.dom('[data-test-driver-card-location]').hasText('13.9126, 100.6068');
        assert.dom('[data-test-driver-card-vehicle]').hasText('Van 7');
        assert.dom('[data-test-driver-card-chips]').containsText('3');
        assert.dom('[data-test-driver-card-call]').hasAttribute('href', 'tel:+6590000000');
        assert.dom(this.element).doesNotContainText(' - ', 'no "-" rows');

        await click('[data-test-driver-card-details]');
        await click('[data-test-driver-card-close]');
        assert.deepEqual(pressed, ['details', 'close']);
    });

    test('offline with only a name: no metrics, order, chips or footer', async function (assert) {
        this.set('driver', { name: 'Bo', online: false, meta: {} });

        await render(hbs`<Map::MarkerCard::Driver @driver={{this.driver}} />`);

        assert.dom('[data-test-driver-card]').hasAttribute('data-test-driver-card', 'offline');
        assert.dom('.sc-vcard-avatar-dot').doesNotHaveClass('is-online');
        assert.dom('.sc-vcard-metrics').doesNotExist();
        assert.dom('[data-test-driver-card-order]').doesNotExist();
        assert.dom('[data-test-driver-card-location]').doesNotExist();
        assert.dom('[data-test-driver-card-chips]').doesNotExist();
        assert.dom('.sc-vcard-footer').doesNotExist();
        assert.dom('[data-test-driver-card-close]').doesNotExist();
    });
});
