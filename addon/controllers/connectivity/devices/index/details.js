import Controller from '@ember/controller';
import { inject as service } from '@ember/service';
import { isArray } from '@ember/array';
import relationCount from '@fleetbase/ember-ui/utils/relation-count';

export default class ConnectivityDevicesIndexDetailsController extends Controller {
    @service('universe/menu-service') menuService;
    @service deviceActions;
    @service hostRouter;
    @service intl;

    get tabs() {
        const registeredTabs = this.menuService.getMenuItems('fleet-ops:component:device:details');
        return [
            {
                route: 'connectivity.devices.index.details.index',
                label: this.intl.t('common.overview'),
            },
            {
                route: 'connectivity.devices.index.details.vehicle',
                label: this.intl.t('device.attachment.asset'),
            },
            {
                route: 'connectivity.devices.index.details.sensors',
                badge: relationCount(this.model, 'sensors'),
                label: this.intl.t('resource.sensors'),
            },
            {
                route: 'connectivity.devices.index.details.events',
                badge: relationCount(this.model, 'events'),
                label: this.intl.t('resource.device-events'),
            },
            ...(isArray(registeredTabs) ? registeredTabs : []),
        ];
    }

    get actionButtons() {
        return [
            {
                icon: 'pencil',
                fn: () => this.hostRouter.transitionTo('console.fleet-ops.connectivity.devices.index.edit', this.model),
                permission: 'fleet-ops update device',
            },
            {
                id: 'more',
                icon: 'ellipsis-h',
                iconPrefix: 'fas',
                renderInPlace: true,
                items: this.deviceActions.attachmentItems(this.model),
            },
        ];
    }
}
