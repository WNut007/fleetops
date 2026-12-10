import Route from '@ember/routing/route';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { rememberOrderForm } from '../../../../utils/order-form-switch';

export default class OperationsOrdersIndexNewRoute extends Route {
    @service notifications;
    @service hostRouter;
    @service abilities;
    @service intl;
    @service sidebar;
    @service currentUser;

    // Reset the draft only when leaving the route. A refresh of this route (e.g. after saving
    // a place or customer from a modal) also transitions, and must keep what was entered.
    resetController(controller, isExiting) {
        if (isExiting) {
            controller.reset();
        }
    }

    activate() {
        this.sidebar.hide();
        rememberOrderForm(this.currentUser, 'quick');
    }

    setupController(controller) {
        super.setupController(...arguments);
        controller.start();
    }

    /** §G: browser back or a link away with unsaved input asks first */
    @action willTransition(transition) {
        return this.controller ? this.controller.guardTransition(transition) : true;
    }

    deactivate() {
        this.sidebar.show();
    }

    beforeModel() {
        if (this.abilities.cannot('fleet-ops create order')) {
            this.notifications.warning(this.intl.t('common.unauthorized-access'));
            return this.hostRouter.transitionTo('console.fleet-ops.operations.orders.index');
        }
    }
}
