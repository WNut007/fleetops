import Component from '@glimmer/component';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';

export default class OrderDetailsDetailComponent extends Component {
    @service orderActions;
    @service driverActions;
    @service mapManager;
    @service intl;

    /** "Dispatched" only until the driver starts: from then on the header's status tells where the order is. */
    get isWaitingToStart() {
        const { dispatched, started, status } = this.args.resource ?? {};
        return Boolean(dispatched) && !started && ['created', 'dispatched'].includes(status);
    }

    get actionButtons() {
        return [
            {
                type: 'default',
                text: this.intl.t('common.edit'),
                icon: 'pencil',
                iconPrefix: 'fas',
                permission: 'fleet-ops update order',
                disabled: this.args.resource.status === 'canceled',
                onClick: () => {
                    this.orderActions.editOrderDetails(this.args.resource);
                },
            },
            {
                type: 'default',
                text: this.args.resource.driver_assigned_uuid ? this.intl.t('order.actions.change-driver') : this.intl.t('order.actions.assign-driver'),
                icon: 'edit',
                iconPrefix: 'fas',
                permission: 'fleet-ops assign-driver-for order',
                disabled: this.args.resource.status === 'canceled',
                onClick: () => {
                    this.orderActions.assignDriver(this.args.resource);
                },
            },
        ];
    }

    @action focusOrderAssignedDriver(driver) {
        this.driverActions.panel.view(driver);
        this.mapManager.focusResource(driver, 18);
    }
}
