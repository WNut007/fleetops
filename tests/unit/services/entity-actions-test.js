import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';

module('Unit | Service | entity-actions', function (hooks) {
    setupTest(hooks);

    hooks.beforeEach(function () {
        const shown = (this.shown = []);
        this.owner.unregister('service:modals-manager');
        this.owner.register(
            'service:modals-manager',
            class extends Service {
                show(name, options) {
                    shown.push(options);
                }
            }
        );
    });

    test('it exists', function (assert) {
        assert.ok(this.owner.lookup('service:entity-actions'));
    });

    test('item modal: item titles and buttons, never "Create new entity"', function (assert) {
        const service = this.owner.lookup('service:entity-actions');
        const store = this.owner.lookup('service:store');

        service.modal.edit(store.createRecord('entity', { name: 'TEST' }));
        assert.strictEqual(this.shown[0].title, 'Add item', 'an unsaved item is "add"');
        assert.strictEqual(this.shown[0].acceptButtonText, 'Add item');

        const saved = store.push({ data: { id: 'e1', type: 'entity', attributes: { name: 'TEST' } } });
        service.modal.edit(saved);
        assert.strictEqual(this.shown[1].title, 'Edit item');
        assert.strictEqual(this.shown[1].acceptButtonText, 'Save changes');

        service.modal.create();
        assert.strictEqual(this.shown[2].title, 'Add item');
        for (const options of this.shown) assert.notOk(/entity/i.test(options.title), `no "entity" title: ${options.title}`);
    });
});
