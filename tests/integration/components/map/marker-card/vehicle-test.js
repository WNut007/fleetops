import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click, waitFor } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { setupIntl } from 'ember-intl/test-support';
import Service from '@ember/service';

// The live map passes a vehicle model; the dashboard's Live Fleet widget passes the same index-resource payload
// as plain JSON. The popup loads the card details (vehicles/{id}/card) once.
const VEHICLE = {
    public_id: 'vehicle_032',
    display_name: 'Isuzu NLR 130 #032',
    make: 'Isuzu',
    model: 'NLR 130',
    plate_number: 'TRK-032',
    online: true,
    speed: 46,
    heading: 66,
    driver_name: 'Kitti',
    location: { type: 'Point', coordinates: [100.6068, 13.9126] },
    trailers: [],
    devices: [],
    meta: { current_order_reference: 'DSV9350729778TH' },
};

const DETAILS = {
    id: 'vehicle_032',
    last_seen_at: new Date().toISOString(),
    speed: 46,
    heading: 66,
    driver: { id: 'driver_1', name: 'Kitti Jaidee', phone: '+66922580001', online: true },
    current_order: { id: 'order_1', tracking: 'DSV9350729778TH', destination: { name: 'Warehouse WH12', street1: null, district: 'Lat Krabang' } },
    trailers: [{ name: 'TRL-07', online: true }],
    devices: [{ name: 'GPS', online: true }],
};

class StubFetchService extends Service {
    response = DETAILS;
    urls = [];
    async get(url) {
        this.urls.push(url);
        return this.response;
    }
}

module('Integration | Component | map/marker-card/vehicle', function (hooks) {
    setupRenderingTest(hooks);
    setupIntl(hooks, 'en-us');

    hooks.beforeEach(function () {
        this.owner.register('service:fetch', StubFetchService);
        this.fetch = this.owner.lookup('service:fetch');
    });

    test('running with an order: status, driver with phone, speed + heading, order block, location, chips, footer', async function (assert) {
        this.set('vehicle', VEHICLE);
        this.set('places', [{ name: 'Don Mueang Airport', location: { type: 'Point', coordinates: [100.6069, 13.913] } }]);
        const pressed = [];
        this.set('press', (name) => () => pressed.push(name));
        this.set('openOrder', (order) => pressed.push(`order:${order.id}`));

        await render(hbs`<Map::MarkerCard::Vehicle
            @vehicle={{this.vehicle}}
            @places={{this.places}}
            @onClose={{this.press "close"}}
            @onFollow={{this.press "follow"}}
            @onHistory={{this.press "history"}}
            @onOpenDetails={{this.press "details"}}
            @onOpenOrder={{this.openOrder}}
        />`);
        await waitFor('[data-test-vehicle-card-call]');

        assert.deepEqual(this.fetch.urls, ['vehicles/vehicle_032/card'], 'details loaded once');
        assert.dom('[data-test-vehicle-card]').hasAttribute('data-test-vehicle-card', 'moving');
        assert.dom('[data-test-vehicle-card-name]').hasText('Isuzu NLR 130 #032');
        assert.dom('[data-test-vehicle-card-status]').includesText('Moving');
        assert.dom('[data-test-vehicle-card-status]').includesText('updated just now');
        assert.dom('[data-test-vehicle-card-driver]').includesText('Kitti Jaidee');
        assert.dom('[data-test-vehicle-card-driver]').includesText('Driver · online');
        assert.dom('[data-test-vehicle-card-call]').hasAttribute('href', 'tel:+66922580001');
        assert.dom('[data-test-vehicle-card-speed]').hasText('46 km/h');
        assert.dom('[data-test-vehicle-card-heading]').includesText('66°');
        assert.dom('[data-test-vehicle-card-heading]').includesText('NE');
        assert.dom('[data-test-vehicle-card-order]').includesText('DSV9350729778TH');
        assert.dom('[data-test-vehicle-card-order]').includesText('To Warehouse WH12 · Lat Krabang');
        assert.dom('[data-test-vehicle-card-location]').includesText('Near Don Mueang Airport');
        assert.dom('[data-test-vehicle-card-location]').includesText('13.9126, 100.6068');
        assert.dom('[data-test-vehicle-card-chips]').includesText('Trailer TRL-07');
        assert.dom('[data-test-vehicle-card-chips]').includesText('GPS online');
        assert.dom(this.element).doesNotIncludeText(' - ', 'no empty "-" fields');

        await click('[data-test-vehicle-card-open-order]');
        await click('[data-test-vehicle-card-follow]');
        await click('[data-test-vehicle-card-history]');
        await click('[data-test-vehicle-card-details]');
        await click('[data-test-vehicle-card-close]');
        assert.deepEqual(pressed, ['order:order_1', 'follow', 'history', 'details', 'close']);
    });

    test('offline without data: dashes for speed and heading, no driver, empty order box, no chips', async function (assert) {
        this.fetch.response = { id: 'vehicle_9', last_seen_at: new Date(Date.now() - 3 * 3600 * 1000).toISOString(), driver: null, current_order: null, trailers: [], devices: [] };
        this.set('vehicle', { public_id: 'vehicle_9', display_name: 'Van 9', online: false, speed: 30, heading: 90, location: null, meta: {} });

        await render(hbs`<Map::MarkerCard::Vehicle @vehicle={{this.vehicle}} />`);
        await waitFor('[data-test-vehicle-card-no-order]');

        assert.dom('[data-test-vehicle-card]').hasAttribute('data-test-vehicle-card', 'offline');
        assert.dom('[data-test-vehicle-card-status]').includesText('Offline');
        assert.dom('[data-test-vehicle-card-status]').includesText('updated 3 hr ago');
        assert.dom('[data-test-vehicle-card-speed]').hasText('—');
        assert.dom('[data-test-vehicle-card-heading]').hasText('—');
        assert.dom('[data-test-vehicle-card-no-driver]').hasText('No driver yet');
        assert.dom('[data-test-vehicle-card-no-order]').hasText('No order in progress');
        assert.dom('[data-test-vehicle-card-call]').doesNotExist();
        assert.dom('[data-test-vehicle-card-chips]').doesNotExist();
        assert.dom('[data-test-vehicle-card-location]').doesNotExist();
        assert.dom('[data-test-vehicle-card-follow]').doesNotExist('a footer action without a handler is hidden');
    });

    test('the tooltip variant uses the live-map payload only: no request, no close, no footer', async function (assert) {
        this.set('vehicle', { ...VEHICLE, displayName: 'Van 7 (SBA1234Z)' });

        await render(hbs`<Map::MarkerCard::Vehicle @vehicle={{this.vehicle}} @variant="tooltip" />`);

        assert.deepEqual(this.fetch.urls, [], 'no details request on hover');
        assert.dom('[data-test-vehicle-card-name]').hasText('Van 7 (SBA1234Z)');
        assert.dom('[data-test-vehicle-card-order]').includesText('DSV9350729778TH');
        assert.dom('[data-test-vehicle-card-close]').doesNotExist();
        assert.dom('.sc-vcard-footer').doesNotExist();
        assert.dom('[data-test-vehicle-card]').hasClass('sc-vcard--tooltip');
    });
});
