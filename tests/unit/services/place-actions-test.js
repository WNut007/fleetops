import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';

module('Unit | Service | place-actions', function (hooks) {
    setupTest(hooks);

    // TODO: Replace this with your real tests.
    test('it exists', function (assert) {
        let service = this.owner.lookup('service:place-actions');
        assert.ok(service);
    });

    test('a Thai postcode that is not 5 digits is not saved', async function (assert) {
        const service = this.owner.lookup('service:place-actions');
        const warnings = [];
        service.notifications = { warning: (text) => warnings.push(text), success() {}, serverError() {} };
        const place = (attrs) => ({ country: 'TH', save: () => assert.step(`saved ${attrs.postal_code}`), ...attrs });

        assert.strictEqual(await service.savePlaceTask.perform(place({ postal_code: '1021' })), undefined);
        assert.strictEqual(warnings.length, 1);
        assert.verifySteps([], 'nothing saved');

        assert.true(service.validate(place({ postal_code: '10210' })));
        assert.true(service.validate(place({ postal_code: null })), 'empty is allowed');
        assert.true(service.validate(place({ postal_code: 'SW1A 1AA', country: 'GB' })), 'other countries have their own format');
        assert.strictEqual(warnings.length, 1);
    });
});
