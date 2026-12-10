import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';
import Controller from '@ember/controller';
import { setupIntl } from 'ember-intl/test-support';

class OrderCreationStub extends Service {
    carried = null;
    newOrder() {
        return { payload: { waypoints: [], entities: [] } };
    }
    addContext() {}
    carry(order) {
        this.carried = order;
    }
    takeCarried() {
        const order = this.carried;
        this.carried = null;
        return order;
    }
}

/** Round 2 G on the quick form (classic create panel): Esc / ยกเลิก / back ask only when something was entered. */
module('Unit | Controller | operations/orders/index/new', function (hooks) {
    setupTest(hooks);
    setupIntl(hooks, 'th-th');

    hooks.beforeEach(function () {
        this.owner.register('service:order-creation', OrderCreationStub);
        this.owner.register(
            'controller:operations/orders/index',
            class extends Controller {
                changeLayout() {}
            }
        );
        for (const name of ['loader', 'universe', 'orderImport', 'events']) {
            if (!this.owner.hasRegistration(`service:${name}`)) this.owner.register(`service:${name}`, class extends Service {});
        }
        const shown = (this.shown = []);
        const transitions = (this.transitions = []);
        this.owner.register(
            'service:modals-manager',
            class extends Service {
                confirm(options) {
                    shown.push(options);
                }
            }
        );
        this.owner.register(
            'service:host-router',
            class extends Service {
                currentURL = '/fleet-ops/operations/orders/new';
                transitionTo(name) {
                    transitions.push(name);
                }
            }
        );
        this.controller = this.owner.lookup('controller:operations/orders/index/new');
        this.controller.start();
    });

    hooks.afterEach(function () {
        this.controller.stop();
    });

    test('nothing entered: ยกเลิก / Esc close at once', function (assert) {
        const esc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
        this.controller.onKeydown(esc);
        assert.strictEqual(this.shown.length, 0);
        assert.deepEqual(this.transitions, ['console.fleet-ops.operations.orders.index']);
    });

    test('something entered: the shared confirm; กรอกต่อ stays, ทิ้ง leaves without a draft', function (assert) {
        this.controller.order.internal_id = 'PO-7';
        this.controller.cancel();
        assert.strictEqual(this.shown.length, 1);
        assert.strictEqual(this.shown[0].title, this.owner.lookup('service:intl').t('order-entry.leave.title'));
        assert.ok(this.shown[0].extraButtonText, 'บันทึกร่าง');

        this.shown[0].decline();
        assert.deepEqual(this.transitions, [], 'กรอกต่อ stays');

        this.controller.cancel();
        this.shown[1].confirm();
        assert.false(this.controller.draftKept);
        assert.strictEqual(this.transitions.length, 1, 'ทิ้ง leaves');
        this.controller.reset();
        assert.notOk(this.controller.order.internal_id, 'a fresh order next time');
    });

    test('บันทึกร่าง keeps the order for the next visit', function (assert) {
        this.controller.order.internal_id = 'PO-8';
        this.controller.cancel();
        this.shown[0].extra();
        assert.true(this.controller.draftKept);
        this.controller.reset();
        assert.strictEqual(this.controller.order.internal_id, 'PO-8');
    });

    test('a link away / browser back with input is held until answered', function (assert) {
        this.controller.order.internal_id = 'PO-9';
        let aborted = 0;
        let retried = 0;
        const transition = { to: { name: 'console.fleet-ops.operations.orders.index' }, abort: () => aborted++, retry: () => retried++ };

        assert.false(this.controller.guardTransition(transition));
        assert.strictEqual(aborted, 1);
        this.shown[0].confirm();
        assert.strictEqual(retried, 1, 'ทิ้ง continues the held transition');
        assert.true(this.controller.guardTransition(transition), 'and lets it through');
    });

    test('Esc with a dropdown / modal / date picker open is theirs', function (assert) {
        this.controller.order.internal_id = 'PO-10';
        const layer = document.createElement('div');
        layer.className = 'ember-basic-dropdown-content';
        document.body.appendChild(layer);
        this.controller.onKeydown(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        layer.remove();
        assert.strictEqual(this.shown.length, 0);
    });

    test('round 2 J: เปิดฟอร์มเต็ม carries what was entered; coming back from ฟอร์มเต็ม takes it over', function (assert) {
        const creation = this.owner.lookup('service:order-creation');
        this.controller.order.internal_id = 'PO-J1';
        const entered = this.controller.order;
        this.controller.openFullForm();
        assert.strictEqual(creation.carried, entered, 'the order goes along');
        assert.deepEqual(this.transitions, ['console.fleet-ops.operations.order-entry'], 'no confirm: nothing is lost');
        assert.strictEqual(this.shown.length, 0);

        // back from ฟอร์มเต็ม with a temperature the quick form can't show
        creation.carry({ internal_id: 'PO-J2', payload: { waypoints: [], entities: [{ name: 'Ice', meta: { temperature: 'frozen' } }] } });
        this.controller.start();
        assert.strictEqual(this.controller.order.internal_id, 'PO-J2');
        assert.true(this.controller.carriedHidden, '"มีข้อมูลบางส่วนแสดงเฉพาะในฟอร์มเต็ม"');
        assert.true(this.controller.isDirty, 'carried input counts as entered: closing asks');
    });
});
