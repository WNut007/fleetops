import Route from '@ember/routing/route';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { rememberOrderForm } from '../../utils/order-form-switch';

/**
 * Single-page order entry, ฟอร์มเต็ม (docs/order-entry/cc-order-entry.md week 1). The side panel (ฟอร์มด่วน) writes
 * through the same order model, validation and API.
 */
export default class OperationsOrderEntryRoute extends Route {
    @service notifications;
    @service hostRouter;
    @service abilities;
    @service intl;
    @service sidebar;
    @service currentUser;

    beforeModel(transition) {
        // where the user came from: closing the page goes back there (§G)
        this.returnTo = transition?.from?.name ?? null;
        if (this.abilities.cannot('fleet-ops create order')) {
            this.notifications.warning(this.intl.t('common.unauthorized-access'));
            return this.hostRouter.transitionTo('console.fleet-ops.operations.orders.index');
        }
    }

    activate() {
        this.sidebar.hide();
        rememberOrderForm(this.currentUser, 'full');
    }

    deactivate() {
        this.sidebar.show();
    }

    setupController(controller) {
        super.setupController(...arguments);
        controller.returnTo = this.returnTo;
        controller.setup();
    }

    /** §G: browser back or any link away from a page with unsaved input asks first (the in-page confirm) */
    @action willTransition(transition) {
        const controller = this.controller;
        if (!controller || transition?.to?.name?.endsWith('operations.order-entry')) return true;
        return controller.guardTransition(transition);
    }

    resetController(controller, isExiting) {
        if (isExiting) {
            controller.teardown();
        }
    }
}
