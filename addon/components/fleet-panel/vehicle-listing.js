import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import PagedList from '../../utils/paged-list';
import contextComponentCallback from '@fleetbase/ember-core/utils/context-component-callback';

export default class FleetPanelVehicleListingComponent extends Component {
    @service store;
    @service fetch;
    @service intl;
    @service notifications;
    @service universe;
    @tracked selected = [];
    @tracked selectable = false;
    @tracked fleet = [];

    /** The fleet's vehicles, one server page at a time (QMS pager). */
    list = new PagedList((params) => this.store.query('vehicle', { fleet: this.fleet.id, ...params }), {
        onLoaded: (vehicles) => contextComponentCallback(this, 'onLoaded', vehicles),
        onError: (error) => this.notifications.serverError(error),
    });

    constructor() {
        super(...arguments);
        const { options = {} } = this.args;

        this.fleet = this.args.fleet;
        this.selectable = this.args.selectable === true || options.selectable === true;
        this.list.load();
    }

    willDestroy() {
        super.willDestroy(...arguments);
        this.list.destroy();
    }

    @action onInput({ target: { value } }) {
        this.list.search(value);
    }

    @action async onAddVehicle(vehicle) {
        try {
            await this.fetch.post('fleets/assign-vehicle', { vehicle: vehicle.id, fleet: this.fleet.id });
            this.list.add(vehicle);
            this.universe.trigger('fleet-ops.fleet.vehicle_assigned', this.fleet, vehicle);
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @action async onRemoveVehicle(vehicle) {
        try {
            await this.fetch.post('fleets/remove-vehicle', { vehicle: vehicle.id, fleet: this.fleet.id });
            this.list.remove(vehicle);
            this.universe.trigger('fleet-ops.fleet.vehicle_unassigned', this.fleet, vehicle);
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @action onSelect(vehicle) {
        if (this.selected.includes(vehicle)) {
            this.selected.removeObject(vehicle);
        } else {
            this.selected.pushObject(vehicle);
        }

        contextComponentCallback(this, 'onSelect', ...arguments);
    }
}
