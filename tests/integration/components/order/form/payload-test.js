import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import Service from '@ember/service';
import { click, fillIn, findAll, render, triggerKeyEvent } from '@ember/test-helpers';
import { A } from '@ember/array';
import { hbs } from 'ember-cli-htmlbars';

/** Round 2 §C: the classic form's สินค้า section is a row list with a quick add (payload.png / payload_n.png). */
module('Integration | Component | order/form/payload', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        const requests = (this.requests = []);
        class OrderCreationStub extends Service {
            requestServiceQuoteRefresh(reason, resource) {
                requests.push({ reason, resource });
            }
        }
        this.owner.register('service:order-creation', OrderCreationStub);
        this.makeOrder = (entities = []) => ({ imported: false, payload: { entities: A(entities), waypoints: A([]) } });
    });

    test('clicking a row edits it in the item modal; the custom confirm does not save the draft', async function (assert) {
        let savedCount = 0;
        let doneCount = 0;
        const entity = {
            isNew: true,
            name: 'Draft box',
            sku: 'BOX-1',
            type: 'entity',
            save() {
                savedCount++;
            },
        };
        const order = this.makeOrder([entity]);
        const edited = [];
        class EntityActionsStub extends Service {
            modal = {
                edit(assertedEntity, options) {
                    edited.push(assertedEntity);
                    options.confirm({
                        done() {
                            doneCount++;
                        },
                    });
                },
            };
        }
        this.owner.register('service:entity-actions', EntityActionsStub);
        this.set('order', order);

        await render(hbs`<Order::Form::Payload @resource={{this.order}} />`);
        assert.dom('[data-test-payload-row]').exists({ count: 1 });
        assert.dom('[data-test-payload-open]').hasText('Draft box');
        assert.dom('[data-test-payload-row]').includesText('SKU BOX-1 · Item', 'SKU and type under the name');

        await click('[data-test-payload-open]');
        assert.deepEqual(edited, [entity], 'the existing item modal opens for the row');
        assert.strictEqual(savedCount, 0, 'the draft is not saved directly');
        assert.strictEqual(doneCount, 1, 'the modal closes');
        assert.strictEqual(this.requests.at(-1).reason, 'entity.edited');
    });

    test('quick add: name + qty + unit, Enter adds the item (meta like the order entry grid) and never submits', async function (assert) {
        const order = this.makeOrder();
        this.set('order', order);
        let submitted = 0;
        this.set('submit', (event) => {
            event.preventDefault();
            submitted++;
        });

        await render(hbs`<form {{on "submit" this.submit}}><Order::Form::Payload @resource={{this.order}} /></form>`);
        assert.dom('[data-test-payload-empty]').exists('empty state');
        assert.dom('[data-test-payload-quick-add]').isDisabled('nothing to add yet');

        await fillIn('[data-test-payload-quick-name]', 'Stretch film 50 cm');
        await fillIn('[data-test-payload-quick-qty]', '20');
        await triggerKeyEvent('[data-test-payload-quick-name]', 'keydown', 'Enter');

        assert.strictEqual(submitted, 0, 'Enter does not submit the order form');
        assert.strictEqual(order.payload.entities.length, 1);
        const added = order.payload.entities[0];
        assert.strictEqual(added.name, 'Stretch film 50 cm');
        assert.strictEqual(added.meta.quantity, 20);
        assert.strictEqual(added.meta.unit, 'ชิ้น', 'the first common unit by default');
        assert.dom('[data-test-payload-quick-name]').hasValue('', 'ready for the next item');
        assert.dom('[data-test-payload-footer]').includesText('1 item');
        assert.dom('[data-test-payload-footer]').includesText('Total quantity 20');
        assert.strictEqual(this.requests.at(-1).reason, 'entity.added');
    });

    test('quick add: the unit is the shared select and the picked unit goes on the item', async function (assert) {
        const order = this.makeOrder();
        this.set('order', order);
        await render(hbs`<Order::Form::Payload @resource={{this.order}} />`);

        assert.dom('[data-test-payload-quick] select').doesNotExist('no native <select>');
        const trigger = '[data-test-payload-quick-unit] .sc-settings-select-trigger';
        assert.dom(trigger).hasText('ชิ้น', 'the first common unit by default');
        assert.dom(trigger).hasClass('form-select', 'looks like the fields next to it');

        await click(trigger);
        const options = findAll('.ember-power-select-option');
        const unit = options[1].textContent.trim();
        await click(options[1]);
        assert.dom(trigger).hasText(unit);

        await fillIn('[data-test-payload-quick-name]', 'Carton');
        await click('[data-test-payload-quick-add]');
        assert.strictEqual(order.payload.entities[0].meta.unit, unit);
        assert.dom('[data-test-payload-row]').includesText(unit);
    });

    test('delete leaves the list for a new item; duplicate inserts a copy below', async function (assert) {
        const order = this.makeOrder();
        this.set('order', order);
        await render(hbs`<Order::Form::Payload @resource={{this.order}} />`);
        await fillIn('[data-test-payload-quick-name]', 'Pallet');
        await click('[data-test-payload-quick-add]');

        await click('[data-test-payload-duplicate]');
        assert.strictEqual(order.payload.entities.length, 2);
        assert.strictEqual(order.payload.entities[1].name, 'Pallet');

        await click(findAll('[data-test-payload-delete]')[1]);
        assert.strictEqual(order.payload.entities.length, 1);
        assert.strictEqual(this.requests.at(-1).reason, 'entity.removed');
    });

    test('more than 10 items: the first 10 + "Show all (N)"', async function (assert) {
        const entities = Array.from({ length: 13 }, (_, i) => ({ isNew: true, name: `Item ${i + 1}`, type: 'entity', meta: { quantity: 1, unit: 'ชิ้น' } }));
        this.set('order', this.makeOrder(entities));
        this.set('openFull', () => assert.step('open-full'));

        await render(hbs`<Order::Form::Payload @resource={{this.order}} @onOpenFullForm={{this.openFull}} />`);
        assert.dom('[data-test-payload-row]').exists({ count: 10 });
        assert.dom('[data-test-payload-show-all]').hasText('Show all (13)');

        await click('[data-test-payload-show-all]');
        assert.dom('[data-test-payload-row]').exists({ count: 13 });

        await click('[data-test-payload-open-full]');
        assert.verifySteps(['open-full']);
    });

    test('a narrow container (< 600px) gets the two-line layout', async function (assert) {
        this.set('order', this.makeOrder([{ isNew: true, name: 'Box', type: 'entity' }]));
        await render(hbs`<div style="width: 480px"><Order::Form::Payload @resource={{this.order}} /></div>`);
        assert.dom('[data-test-payload]').hasClass('is-narrow');

        await render(hbs`<div style="width: 760px"><Order::Form::Payload @resource={{this.order}} /></div>`);
        assert.dom('[data-test-payload]').doesNotHaveClass('is-narrow');
    });
});
