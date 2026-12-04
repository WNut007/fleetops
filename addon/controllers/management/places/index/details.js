import Controller from '@ember/controller';
import { inject as service } from '@ember/service';
import { isArray } from '@ember/array';

export default class ManagementPlacesIndexDetailsController extends Controller {
    @service intl;
    @service('universe/menu-service') menuService;
    @service hostRouter;

    /** Drawer header meta chips (part 9a.4). */
    get headerMeta() {
        const place = this.model ?? {};
        const address = [place.street1, place.city].filter(Boolean).join(', ');
        return [
            { icon: 'map-pin', text: address && address !== place.name ? address : null },
            { icon: 'phone', text: place.phone },
            { icon: 'hashtag', text: place.public_id },
        ];
    }

    get tabs() {
        const registeredTabs = this.menuService.getMenuItems('fleet-ops:component:place:details');
        return [
            {
                route: 'management.places.index.details.index',
                label: this.intl.t('fleetops-ui.js.controllers.management.places.index.details.overview'),
            },
            ...(isArray(registeredTabs) ? registeredTabs : []),
        ];
    }

    get actionButtons() {
        return [
            {
                icon: 'pencil',
                fn: () => this.hostRouter.transitionTo('console.fleet-ops.management.places.index.edit', this.model),
            },
        ];
    }
}
