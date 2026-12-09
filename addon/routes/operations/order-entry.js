import Route from '@ember/routing/route';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';

/**
 * New single-page order entry ("ลองแบบใหม่", docs/order-entry/cc-order-entry.md week 1). Opt-in: the old create-order
 * panel stays the default; this page writes through the same order model, validation and API.
 */
export default class OperationsOrderEntryRoute extends Route {
    @service notifications;
    @service hostRouter;
    @service abilities;
    @service intl;
    @service sidebar;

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
