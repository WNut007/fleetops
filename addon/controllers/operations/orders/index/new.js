import Controller, { inject as controller } from '@ember/controller';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { task } from 'ember-concurrency';
import { debug } from '@ember/debug';
import { entryFingerprint } from '../../order-entry';
import { ORDER_FORM_ROUTES, quickFormHides } from '../../../../utils/order-form-switch';

export default class OperationsOrdersIndexNewController extends Controller {
    @controller('operations.orders.index') index;
    @service loader;
    @service intl;
    @service universe;
    @service notifications;
    @service hostRouter;
    @service placeActions;
    @service customerActions;
    @service vendorActions;
    @service entityActions;
    @service orderImport;
    @service orderCreation;
    @service orderValidation;
    @service events;
    @service sidebar;
    @service modalsManager;
    @service resourceContextPanel;
    @tracked order = this.orderCreation.newOrder();
    @tracked overlay;
    /** §G: "บันทึกร่าง" keeps the entered order for the next visit (this browser session) */
    @tracked draftKept = false;
    /** carried from ฟอร์มเต็ม with fields this form has no place for (kept, only not shown) */
    @tracked carriedHidden = false;
    confirmingLeave = false;
    pendingLeave = null;
    allowLeave = false;
    openedFingerprint = '';

    /** action buttons */
    get actionButtons() {
        return [
            {
                id: 'open-full-form',
                permission: 'fleet-ops create order',
                text: this.intl.t('order-entry.open-full'),
                icon: 'expand',
                type: 'default',
                onClick: this.openFullForm,
            },
            {
                id: 'import',
                permission: 'fleet-ops import order',
                text: this.intl.t('common.import'),
                icon: 'upload',
                type: 'magic',
                onClick: () => this.orderImport.promptImport(this.order),
            },
            {
                icon: 'ellipsis-h',
                triggerClass: 'hidden md:flex',
                items: [
                    {
                        icon: 'user-plus',
                        text: this.intl.t('order.actions.create-new-customer'),
                        fn: this.customerActions.modal.create,
                    },
                    {
                        icon: 'truck',
                        text: this.intl.t('order.actions.create-new-facilitator'),
                        fn: this.vendorActions.modal.create,
                    },
                    {
                        icon: 'map-pin',
                        text: this.intl.t('order.actions.create-new-place'),
                        fn: this.placeActions.modal.create,
                    },
                ],
            },
        ];
    }

    @task *save(order) {
        if (this.orderValidation.validationFails(order)) return;

        // Display loader
        this.loader.showLoader('body', { loadingMessage: this.intl.t('common.creating-resource', { resource: this.intl.t('resource.order') }) + '...' });

        try {
            // Trigger creating event
            this.universe.trigger('fleet-ops.order.creating', order);

            // Save custom field values
            if (order.cfManager) {
                const { created: customFieldValues } = yield order.cfManager.saveTo(order);
                order.custom_field_values.pushObjects(customFieldValues);
            }

            // Save order
            const createdOrder = yield this.orderCreation.save(order);
            this.events.trackResourceCreated(order);

            // Trigger created event
            this.universe.trigger('fleet-ops.order.created', createdOrder);

            // Order creation completed (the draft is used up: leave without asking)
            this.draftKept = false;
            this.allowLeave = true;
            yield this.hostRouter.transitionTo('console.fleet-ops.operations.orders.index.details', createdOrder);
            this.notifications.success(this.intl.t('common.resource-created-success-name', { resource: this.intl.t('resource.order'), resourceName: createdOrder.tracking }));
        } catch (err) {
            console.error(err);
            debug('Error creating order: ' + err.message);
            this.notifications.serverError(err);
        } finally {
            this.loader.removeLoader();
        }
    }

    @action setup() {
        this.index.changeLayout('map');
    }

    /* ── §G: Esc / ยกเลิก / browser back on the quick form ─────────────────────────────────────────────── */

    /** route activate: baseline + Esc listener (the panel itself has no Esc) */
    start() {
        this.confirmingLeave = false;
        this.pendingLeave = null;
        this.allowLeave = false;
        // switched here from ฟอร์มเต็ม: continue with that order (it counts as entered, so closing asks)
        const carried = this.orderCreation.takeCarried?.();
        this.carriedHidden = false;
        if (carried) {
            this.order = carried;
            this.draftKept = false;
            this.orderCreation.addContext?.('order', carried);
            this.carriedHidden = quickFormHides(carried);
            this.openedFingerprint = entryFingerprint({ payload: {} });
        } else {
            this.openedFingerprint = this.draftKept ? '' : entryFingerprint(this.order);
            if (this.draftKept) this.orderCreation.addContext?.('order', this.order);
        }
        this._keydown ??= (event) => this.onKeydown(event);
        document.addEventListener('keydown', this._keydown);
    }

    stop() {
        if (this._keydown) document.removeEventListener('keydown', this._keydown);
    }

    get isDirty() {
        if (this.draftKept) return false;
        return entryFingerprint(this.order) !== this.openedFingerprint;
    }

    /**
     * Esc closes one layer at a time: an open list / menu / date picker / modal handles the key itself (and stops
     * it), a drawer on top closes first; only then the form. Esc never submits.
     */
    onKeydown(event) {
        if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || this.confirmingLeave) return;
        const layerOpen = document.querySelector('.flb--modal.show, .ember-basic-dropdown-content, .air-datepicker.-active-');
        if (layerOpen || this.resourceContextPanel.getActive?.()) return;
        event.preventDefault();
        this.cancel();
    }

    /** "เปิดฟอร์มเต็ม": the order goes along (round 2 J.44) */
    @action openFullForm() {
        if (this.isDirty || this.draftKept) this.orderCreation.carry(this.order);
        this.draftKept = false;
        this.allowLeave = true;
        return this.hostRouter.transitionTo(ORDER_FORM_ROUTES.full);
    }

    /** ยกเลิก / X / Esc: close at once when nothing was entered, otherwise the shared confirm */
    @action cancel() {
        if (!this.isDirty) return this.leave();
        this.pendingLeave = null;
        this.askLeave();
    }

    /** route willTransition: a link away or browser back with unsaved input asks first */
    guardTransition(transition) {
        if (this.allowLeave || !this.isDirty) return true;
        if (transition.to?.name?.startsWith('console.fleet-ops.operations.orders.index.new')) return true;
        transition.abort();
        const url = this.hostRouter.currentURL;
        if (transition.intent?.url && url && typeof window !== 'undefined') {
            const root = String(this.hostRouter.rootURL ?? '/').replace(/\/$/, '');
            window.history.pushState(window.history.state, '', `${root}${url}`);
        }
        this.pendingLeave = transition;
        this.askLeave();
        return false;
    }

    /** "ปิดหน้านี้?" [บันทึกร่าง] [กรอกต่อ] [ทิ้ง]: กรอกต่อ has the focus, Esc = กรอกต่อ (shared confirm, M.65) */
    askLeave() {
        if (this.confirmingLeave) return;
        this.confirmingLeave = true;
        this.modalsManager.confirm({
            title: this.intl.t('order-entry.leave.title'),
            body: this.intl.t('order-entry.leave.body'),
            acceptButtonText: this.intl.t('order-entry.leave.discard'),
            acceptButtonScheme: 'danger',
            acceptButtonIcon: 'trash',
            declineButtonText: this.intl.t('order-entry.leave.stay'),
            extraButtonText: this.intl.t('order-entry.keep-draft'),
            extraButtonIcon: 'floppy-disk',
            extra: () => {
                this.draftKept = true;
                this.notifications.success(this.intl.t('order-entry.draft-kept'));
                this.leave();
            },
            confirm: () => {
                this.draftKept = false;
                this.leave();
            },
            decline: () => {
                this.confirmingLeave = false;
                this.pendingLeave = null;
            },
        });
    }

    leave() {
        const pending = this.pendingLeave;
        this.confirmingLeave = false;
        this.pendingLeave = null;
        this.allowLeave = true;
        if (pending) return pending.retry();
        return this.hostRouter.transitionTo('console.fleet-ops.operations.orders.index');
    }

    /** leaving the route: a kept draft stays for the next visit, anything else starts fresh */
    reset() {
        this.stop();
        if (this.draftKept) return;
        this.order = this.orderCreation.newOrder();
    }
}
