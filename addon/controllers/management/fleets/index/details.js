import Controller from '@ember/controller';
import { inject as service } from '@ember/service';
import { isArray } from '@ember/array';
import relationCount from '@fleetbase/ember-ui/utils/relation-count';

export default class ManagementFleetsIndexDetailsController extends Controller {
    @service('universe/menu-service') menuService;
    @service fleetActions;
    @service hostRouter;
    @service intl;

    /** Drawer header meta chips (part 9a.4). */
    get headerMeta() {
        const fleet = this.model ?? {};
        const drivers = fleet.drivers_count ?? fleet.drivers?.length;
        const vehicles = fleet.vehicles_count ?? fleet.vehicles?.length;
        return [
            { icon: 'id-card', text: typeof drivers === 'number' ? this.intl.t('fleetops-ui.common.drivers-count', { count: drivers }) : null },
            { icon: 'truck', text: typeof vehicles === 'number' ? this.intl.t('fleetops-ui.common.vehicles-count', { count: vehicles }) : null },
            { icon: 'map', text: fleet.zone?.name ?? fleet.service_area?.name },
        ];
    }

    get tabs() {
        const registeredTabs = this.menuService.getMenuItems('fleet-ops:component:fleet:details');
        return [
            {
                route: 'management.fleets.index.details.index',
                label: this.intl.t('fleetops-ui.js.controllers.management.fleets.index.details.overview'),
            },
            {
                route: 'management.fleets.index.details.vehicles',
                badge: relationCount(this.model, 'vehicles'),
                label: this.intl.t('fleetops-ui.js.controllers.management.fleets.index.details.vehicles'),
            },
            {
                route: 'management.fleets.index.details.drivers',
                badge: relationCount(this.model, 'drivers'),
                label: this.intl.t('menu.drivers'),
            },
            ...(isArray(registeredTabs) ? registeredTabs : []),
        ];
    }

    get actionButtons() {
        return [
            {
                icon: 'pencil',
                fn: () => this.hostRouter.transitionTo('console.fleet-ops.management.fleets.index.edit', this.model),
                permission: 'fleet-ops update fleet',
            },
            {
                id: 'more',
                icon: 'ellipsis-h',
                iconPrefix: 'fas',
                renderInPlace: true,
                items: this.fleetActions.detailsMenuItems(this.model),
            },
        ];
    }
}
