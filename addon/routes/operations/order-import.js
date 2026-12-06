import Route from '@ember/routing/route';
import { inject as service } from '@ember/service';

/**
 * Many orders from Excel (docs/order-entry/cc-order-entry.md §4, week 3), reached from the new order page.
 * The existing import (orders list, old panel) is unchanged.
 */
export default class OperationsOrderImportRoute extends Route {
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

    /** what the order page already has: customer, order type, pickup */
    model() {
        const order = this.controllerFor('operations.order-entry')?.order;
        return { customer: order?.customer ?? null, orderConfig: order?.order_config ?? null, pickup: order?.payload?.pickup ?? null };
    }

    activate() {
        this.sidebar.hide();
    }

    deactivate() {
        this.sidebar.show();
    }
}
