import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { ORDER_FORM_ROUTES, lastOrderForm, rememberOrderForm } from '../../utils/order-form-switch';

/**
 * "สร้างออเดอร์ใหม่" as a split button (round 2 J.45): the main part opens the form this user used last (ฟอร์มด่วน
 * by default); the caret lists ฟอร์มด่วน / ฟอร์มเต็ม / นำเข้า Excel. The choice is remembered in this browser only.
 */
export default class OrderNewOrderButtonComponent extends Component {
    @service hostRouter;
    @service currentUser;
    @service intl;
    @tracked last = lastOrderForm(this.currentUser);

    get lastLabel() {
        return this.intl.t(this.last === 'full' ? 'order-entry.full-form-name' : 'order-entry.quick-form-name');
    }

    get forms() {
        return [
            { key: 'quick', icon: 'lightning', label: this.intl.t('order-entry.quick-form-name'), current: this.last === 'quick', permission: 'fleet-ops create order' },
            { key: 'full', icon: 'file-text', label: this.intl.t('order-entry.full-form-name'), current: this.last === 'full', permission: 'fleet-ops create order' },
        ];
    }

    @action openLast() {
        return this.open(this.last);
    }

    @action open(form) {
        if (form === 'quick' || form === 'full') {
            rememberOrderForm(this.currentUser, form);
            this.last = form;
        }
        return this.hostRouter.transitionTo(ORDER_FORM_ROUTES[form]);
    }
}
