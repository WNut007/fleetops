import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import PagedList from '../../utils/paged-list';
import contextComponentCallback from '@fleetbase/ember-core/utils/context-component-callback';

export default class FleetPanelDriverListingComponent extends Component {
    @service store;
    @service fetch;
    @service intl;
    @service universe;
    @service notifications;

    /**
     * The selected drivers.
     *
     * @var {Array}
     * @memberof FleetPanelDriverListingComponent
     */
    @tracked selected = [];

    /**
     * Determines if list of drivers should be selectable.
     *
     * @var {Boolean}
     * @memberof FleetPanelDriverListingComponent
     */
    @tracked selectable = false;

    /**
     * The fleet managing drivers for.
     *
     * @var {FleetModel}
     * @memberof FleetPanelDriverListingComponent
     */
    @tracked fleet;

    /** The fleet's drivers, one server page at a time (QMS pager). */
    list = new PagedList((params) => this.store.query('driver', { fleet: this.fleet.id, ...params }), {
        onLoaded: (drivers) => contextComponentCallback(this, 'onLoaded', drivers),
        onError: (error) => this.notifications.serverError(error),
    });

    /**
     * Creates an instance of FleetPanelDriverListingComponent.
     * @memberof FleetPanelDriverListingComponent
     */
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

    /**
     * Handles input events to initiate search.
     * @action
     * @param {Object} event - The input event.
     * @memberof FleetPanelDriverListringComponent
     */
    @action onInput({ target: { value } }) {
        this.list.search(value);
    }

    /**
     * Assigns a driver to the fleet.
     * @action
     * @param {DriverModel} driver - The driver to be added.
     * @memberof FleetPanelDriverListringComponent
     */
    @action async onAddDriver(driver) {
        try {
            await this.fetch.post('fleets/assign-driver', { driver: driver.id, fleet: this.fleet.id });
            this.list.add(driver);
            this.universe.trigger('fleet-ops.fleet.driver_assigned', this.fleet, driver);
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    /**
     * Removes a driver from the fleet.
     * @action
     * @param {DriverModel} driver - The driver to be removed.
     * @memberof FleetPanelDriverListringComponent
     */
    @action async onRemoveDriver(driver) {
        try {
            await this.fetch.post('fleets/remove-driver', { driver: driver.id, fleet: this.fleet.id });
            this.list.remove(driver);
            this.universe.trigger('fleet-ops.fleet.driver_unassigned', this.fleet, driver);
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    /**
     * Selects or deselects a driver.
     * @action
     * @param {DriverModel} driver - The driver to be selected or deselected.
     * @memberof FleetPanelDriverListringComponent
     */
    @action onSelect(driver) {
        if (this.selected.includes(driver)) {
            this.selected.removeObject(driver);
        } else {
            this.selected.pushObject(driver);
        }

        contextComponentCallback(this, 'onSelect', ...arguments);
    }
}
