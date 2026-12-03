import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, click } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import { setupIntl } from 'ember-intl/test-support';

module('Integration | Component | map/marker-card/place', function (hooks) {
    setupRenderingTest(hooks);
    setupIntl(hooks, 'en-us');

    test('name, type, short + full address, coordinates, phone; zoom and details', async function (assert) {
        const pressed = [];
        this.set('place', {
            name: 'QA ลูกค้า ร้าน 3',
            type: 'customer_store',
            street1: 'ถ.รังสิต-นครนายก',
            district: 'ธัญบุรี',
            address: 'QA ลูกค้า ร้าน 3, ถ.รังสิต-นครนายก, ธัญบุรี, ปทุมธานี 12110, Thailand',
            phone: '+66810000000',
            location: { type: 'Point', coordinates: [100.712345, 14.012345] },
        });
        this.set('zoom', () => pressed.push('zoom'));
        this.set('details', () => pressed.push('details'));
        this.set('close', () => pressed.push('close'));

        await render(hbs`<Map::MarkerCard::Place @place={{this.place}} @onZoom={{this.zoom}} @onOpenDetails={{this.details}} @onClose={{this.close}} />`);

        assert.dom('[data-test-place-card-name]').hasText('QA ลูกค้า ร้าน 3');
        assert.dom('[data-test-place-card-type]').exists();
        assert.dom('[data-test-place-card-short]').hasText('ถ.รังสิต-นครนายก, ธัญบุรี');
        assert.dom('[data-test-place-card-full]').containsText('ปทุมธานี');
        assert.dom('[data-test-place-card-coordinates]').hasText('14.0123, 100.7123');
        assert.dom('[data-test-place-card-phone]').hasAttribute('href', 'tel:+66810000000');

        await click('[data-test-place-card-zoom]');
        await click('[data-test-place-card-details]');
        assert.deepEqual(pressed, ['zoom', 'details']);
    });

    test('a bare place shows only what it has', async function (assert) {
        this.set('place', { name: 'Depot', location: { type: 'Point', coordinates: [0, 0] } });

        await render(hbs`<Map::MarkerCard::Place @place={{this.place}} />`);

        assert.dom('[data-test-place-card-name]').hasText('Depot');
        assert.dom('[data-test-place-card-type]').doesNotExist();
        assert.dom('[data-test-place-card-address]').doesNotExist();
        assert.dom('[data-test-place-card-chips]').doesNotExist();
        assert.dom('.sc-vcard-footer').doesNotExist();
    });
});
