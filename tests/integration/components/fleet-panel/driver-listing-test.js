import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { click, render } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import Service from '@ember/service';

module('Integration | Component | fleet-panel/driver-listing', function (hooks) {
    setupRenderingTest(hooks);

    test('it shows one server page of the fleet and asks for the next', async function (assert) {
        const asked = [];
        this.owner.register(
            'service:store',
            class extends Service {
                query(modelName, params) {
                    asked.push([modelName, params]);
                    return Promise.resolve(Object.assign([{ id: `driver_${params.page}`, name: `Driver ${params.page}` }], { meta: { total: 31, current_page: params.page, last_page: 2 } }));
                }
            }
        );
        this.set('fleet', { id: 'fleet_1' });

        await render(hbs`<FleetPanel::DriverListing @fleet={{this.fleet}} />`);

        assert.deepEqual(asked, [['driver', { fleet: 'fleet_1', limit: 30, page: 1 }]]);
        assert.dom(this.element).includesText('Driver 1');
        assert.dom('[data-test-pagination]').exists();

        const buttons = this.element.querySelectorAll('[data-test-pagination] button');
        await click(buttons[buttons.length - 1]);

        assert.deepEqual(asked.at(-1), ['driver', { fleet: 'fleet_1', limit: 30, page: 2 }]);
        assert.dom(this.element).includesText('Driver 2');
    });
});
