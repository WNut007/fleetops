import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { task } from 'ember-concurrency';
import { CREW_ROLES } from '../../utils/order-installations';

/**
 * @arg {Array<{uuid?: string, name: string, role: string, present?: boolean}>} crew
 * @arg {Function} onChange  gets the whole new list
 * @arg {string} vendorId    the contractor, whose crew list is offered
 */
export default class InstallationCrewEditorComponent extends Component {
    @service fetch;
    @service intl;
    @service notifications;
    @tracked people = [];
    @tracked name = '';

    constructor() {
        super(...arguments);
        this.loadPeople.perform();
    }

    get crew() {
        return this.args.crew ?? [];
    }

    get rows() {
        return this.crew.map((member, index) => ({ member, index }));
    }

    get roles() {
        return CREW_ROLES.map((value) => ({ value, label: this.intl.t(`installation.roles.${value}`) }));
    }

    get suggestions() {
        return this.people.map((person) => ({
            ...person,
            selected: this.crew.some((member) => member.name === person.name),
            roleLabel: this.intl.t(`installation.roles.${person.role}`),
        }));
    }

    change(crew) {
        this.args.onChange?.(crew);
    }

    @action reload() {
        this.loadPeople.perform();
    }

    @action togglePerson(person) {
        if (person.selected) {
            return this.change(this.crew.filter((member) => member.name !== person.name));
        }
        this.change([...this.crew, { name: person.name, role: person.role }]);
    }

    @action setRole(index, role) {
        this.change(this.crew.map((member, at) => (at === index ? { ...member, role } : member)));
    }

    @action remove(index) {
        this.change(this.crew.filter((_member, at) => at !== index));
    }

    @action setName(event) {
        this.name = event.target.value;
    }

    /** Enter adds the name; it must not submit the order form around it */
    @action onKeydown(event) {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        this.add();
    }

    /** also on leaving the field, so a typed name is never lost */
    @action add() {
        const name = this.name.trim();
        this.name = '';
        if (!name || this.crew.some((member) => member.name === name)) return;
        this.change([...this.crew, { name, role: 'technician' }]);
    }

    @task({ restartable: true }) *loadPeople() {
        this.people = [];
        if (!this.args.vendorId) return;
        try {
            const { personnels } = yield this.fetch.get(`vendors/${this.args.vendorId}/personnels`, {}, { namespace: 'int/v1' });
            this.people = (personnels ?? []).filter((person) => person.name && CREW_ROLES.includes(person.role));
        } catch (error) {
            this.notifications.serverError(error);
        }
    }
}
