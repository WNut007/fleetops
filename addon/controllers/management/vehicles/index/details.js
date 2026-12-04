import Controller from '@ember/controller';
import { inject as service } from '@ember/service';
import { isArray } from '@ember/array';
import relationCount from '@fleetbase/ember-ui/utils/relation-count';

export default class ManagementVehiclesIndexDetailsController extends Controller {
    @service vehicleActions;
    @service('universe/menu-service') menuService;
    @service hostRouter;
    @service intl;

    get tabs() {
        const registeredTabs = this.menuService.getMenuItems('fleet-ops:component:vehicle:details');
        return [
            {
                id: 'index',
                route: 'management.vehicles.index.details.index',
                label: this.intl.t('fleetops-ui.js.controllers.management.vehicles.index.details.overview'),
            },
            {
                id: 'positions',
                route: 'management.vehicles.index.details.positions',
                label: this.intl.t('fleetops-ui.js.controllers.management.vehicles.index.details.positions'),
            },
            {
                id: 'devices',
                route: 'management.vehicles.index.details.devices',
                badge: relationCount(this.model, 'devices'),
                label: this.intl.t('fleetops-ui.js.controllers.management.vehicles.index.details.devices'),
            },
            {
                id: 'trailers',
                route: 'management.vehicles.index.details.trailers',
                badge: relationCount(this.model, 'trailers'),
                label: this.intl.t('resource.trailers'),
            },
            {
                id: 'equipment',
                route: 'management.vehicles.index.details.equipment',
                badge: relationCount(this.model, 'equipments'),
                label: this.intl.t('resource.equipment'),
            },
            {
                id: 'schedules',
                route: 'management.vehicles.index.details.schedules',
                label: this.intl.t('fleetops-ui.js.controllers.management.vehicles.index.details.schedules'),
            },
            {
                id: 'work-orders',
                route: 'management.vehicles.index.details.work-orders',
                label: this.intl.t('fleetops-ui.js.controllers.management.vehicles.index.details.work-orders'),
            },
            {
                id: 'maintenance-history',
                route: 'management.vehicles.index.details.maintenance-history',
                label: this.intl.t('fleetops-ui.js.controllers.management.vehicles.index.details.maintenance'),
            },
            {
                id: 'inspections',
                route: 'management.vehicles.index.details.inspections',
                label: this.intl.t('resource.inspections'),
            },
            ...(isArray(registeredTabs) ? registeredTabs : []),
        ];
    }

    get actionButtons() {
        return [
            {
                icon: 'pencil',
                fn: () => this.hostRouter.transitionTo('console.fleet-ops.management.vehicles.index.edit', this.model),
                permission: 'fleet-ops update vehicle',
            },
            {
                id: 'more',
                // Actions dropdown — shared with the vehicle context panel
                icon: 'ellipsis-h',
                iconPrefix: 'fas',
                renderInPlace: true,
                items: this.vehicleActions.detailsMenuItems(this.model, {
                    onDeleted: () => this.hostRouter.transitionTo('console.fleet-ops.management.vehicles.index'),
                }),
            },
        ];
    }
}
