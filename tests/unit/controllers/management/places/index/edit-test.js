import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import { setupIntl } from 'ember-intl/test-support';
import Service from '@ember/service';

module('Unit | Controller | management/places/index/edit', function (hooks) {
    setupTest(hooks);
    setupIntl(hooks, 'th-th');

    hooks.beforeEach(function () {
        this.owner.register('service:host-router', class extends Service {});
        this.owner.register('service:hostRouter', class extends Service {});
        this.owner.register('service:events', class extends Service {});
        this.owner.register(
            'service:place-actions',
            class extends Service {
                titleOf(place) {
                    return place.name;
                }
            }
        );
    });

    test('the title names the place, never the raw address with the country (round 2 §F.26)', function (assert) {
        const controller = this.owner.lookup('controller:management/places/index/edit');
        controller.model = { name: 'คลัง A', address: 'คลัง A - 30 ถนนวิภาวดีรังสิต, 10121, THAILAND' };
        assert.true(controller.headerTitle.includes('คลัง A'), controller.headerTitle);
        assert.notOk(controller.headerTitle.includes('THAILAND'));
    });
});
