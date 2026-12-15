import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import PagedList from '../../utils/paged-list';
import contextComponentCallback from '@fleetbase/ember-core/utils/context-component-callback';

export default class FleetDriverListingComponent extends Component {
    @service store;
    @service fetch;
    @service intl;
    @service universe;
    @service notifications;
    @tracked selected = [];
    @tracked selectable = false;
    @tracked fleet;

    /** The fleet's drivers, one server page at a time (QMS pager). */
    list = new PagedList((params) => this.store.query('driver', { fleet: this.fleet.id, ...params }), {
        onLoaded: (drivers) => contextComponentCallback(this, 'onLoaded', drivers),
        onError: (error) => this.notifications.serverError(error),
    });

    constructor() {
        super(...arguments);
        const { options = {} } = this.args;

        this.fleet = this.args.resource;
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

    @action async onAddDriver(driver) {
        try {
            await this.fetch.post('fleets/assign-driver', { driver: driver.id, fleet: this.fleet.id });
            this.list.add(driver);
            this.universe.trigger('fleet-ops.fleet.driver_assigned', this.fleet, driver);
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @action async onRemoveDriver(driver) {
        try {
            await this.fetch.post('fleets/remove-driver', { driver: driver.id, fleet: this.fleet.id });
            this.list.remove(driver);
            this.universe.trigger('fleet-ops.fleet.driver_unassigned', this.fleet, driver);
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @action onSelect(driver) {
        if (this.selected.includes(driver)) {
            this.selected.removeObject(driver);
        } else {
            this.selected.pushObject(driver);
        }

        contextComponentCallback(this, 'onSelect', ...arguments);
    }
}
