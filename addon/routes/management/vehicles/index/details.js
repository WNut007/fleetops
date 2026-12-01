import Route from '@ember/routing/route';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import reloadIndexResource from '../../../../utils/reload-index-resource';

export default class ManagementVehiclesIndexDetailsRoute extends Route {
    @service store;
    @service notifications;
    @service hostRouter;
    @service abilities;
    @service intl;

    @action error(error) {
        this.notifications.serverError(error);
        if (typeof error.message === 'string' && error.message.endsWith('not found')) {
            return this.hostRouter.transitionTo('console.fleet-ops.management.vehicles.index');
        }
    }

    beforeModel() {
        if (this.abilities.cannot('fleet-ops view vehicle')) {
            this.notifications.warning(this.intl.t('common.unauthorized-access'));
            return this.hostRouter.transitionTo('console.fleet-ops.management.vehicles.index');
        }
    }

    model(params) {
        return this.store.findRecord('vehicle', params.public_id);
    }

    /** A vehicle from a list or the live map may be compact: show the full vehicle. */
    async afterModel(model) {
        await reloadIndexResource(model);
        if (model && typeof model.loadDriver === 'function') {
            model.loadDriver();
        }
    }
}
