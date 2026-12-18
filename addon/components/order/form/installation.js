import Component from '@glimmer/component';
import { action, get, set } from '@ember/object';
import { StopInstallation, hasInstallationSteps, itemsForStop } from '../../../utils/order-installations';

/**
 * @arg {Order} order
 * @arg {Waypoint} waypoint  the stop; without one, the order's single drop-off
 * @arg {number} index       the stop's position in the route
 */
export default class OrderFormInstallationComponent extends Component {
    get holder() {
        return this.args.waypoint ?? this.args.order;
    }

    /** kept on the stop itself, so it follows the stop when the route is sorted or the form is switched */
    get key() {
        return this.args.waypoint ? 'installation' : 'dropoff_installation';
    }

    get job() {
        return get(this.holder, this.key) ?? null;
    }

    get changesConfig() {
        return !hasInstallationSteps(this.args.order?.order_config);
    }

    get items() {
        const place = this.args.waypoint ? this.args.waypoint.place : this.args.order?.payload?.dropoff;
        return itemsForStop(this.args.order, place, this.args.index).map((entity) => ({ entity, selected: !this.job?.excluded.includes(entity) }));
    }

    @action toggle(isOn) {
        set(this.holder, this.key, isOn ? new StopInstallation() : null);
    }

    @action toggleItem(entity) {
        const { excluded } = this.job;
        this.job.excluded = excluded.includes(entity) ? excluded.filter((item) => item !== entity) : [...excluded, entity];
    }
}
