import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { task } from 'ember-concurrency';
import { CREW_ROLES } from '../../utils/order-installations';

const API = { namespace: 'int/v1' };

/** @arg {Vendor} vendor  its personnel with a crew role, kept apart from the people who sign in for it */
export default class VendorCrewListComponent extends Component {
    @service fetch;
    @service intl;
    @service notifications;
    @tracked crew = [];
    @tracked name = '';
    @tracked phone = '';
    @tracked role = 'technician';

    constructor() {
        super(...arguments);
        this.load.perform();
    }

    get path() {
        return `vendors/${this.args.vendor.id}/personnels`;
    }

    get roles() {
        return CREW_ROLES.map((value) => ({ value, label: this.intl.t(`installation.roles.${value}`) }));
    }

    @action submit(event) {
        event.preventDefault();
        this.add.perform();
    }

    @task *load() {
        try {
            const { personnels } = yield this.fetch.get(this.path, {}, API);
            this.crew = (personnels ?? []).filter((person) => CREW_ROLES.includes(person.role));
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @task({ drop: true }) *add() {
        const name = this.name.trim();
        if (!name) return;
        try {
            const { personnel } = yield this.fetch.post(this.path, { name, phone: this.phone.trim() || null, role: this.role, create_login: false }, API);
            this.crew = [...this.crew, personnel];
            this.name = '';
            this.phone = '';
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @task *remove(person) {
        try {
            yield this.fetch.delete(`${this.path}/${person.id}`, {}, API);
            this.crew = this.crew.filter((other) => other.id !== person.id);
        } catch (error) {
            this.notifications.serverError(error);
        }
    }
}
