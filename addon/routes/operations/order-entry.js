import Route from '@ember/routing/route';
import { inject as service } from '@ember/service';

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

    beforeModel() {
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
        controller.setup();
    }

    resetController(controller, isExiting) {
        if (isExiting) {
            controller.teardown();
        }
    }
}
