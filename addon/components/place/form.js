import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { next } from '@ember/runloop';
import { isThai } from '../../services/thai-address';

/**
 * Place form, the one address form of the app: name + country, then the address in the ShipCode QMS layout (address line,
 * จังหวัด, รหัสไปรษณีย์, อำเภอ / เขต, ตำบล / แขวง: <Place::ThaiArea>), then what only TMS has. The values go into the
 * existing columns (ตำบล → neighborhood, อำเภอ → city). Other countries get free-text State / Postcode / City.
 */
export default class PlaceFormComponent extends Component {
    @service currentUser;
    @tracked coordinatesInput;

    constructor() {
        super(...arguments);
        const resource = this.args.resource;
        // a new place starts in the company's country; an existing one opens exactly as saved
        // (after this render: the form has already read the country)
        if (resource?.isNew && !resource.country) {
            next(() => {
                if (this.isDestroying || this.isDestroyed || resource.country) return;
                resource.set?.('country', this.currentUser.company?.country || 'TH');
            });
        }
    }

    get isThai() {
        return isThai(this.args.resource?.country);
    }

    @action onCountryChange(country) {
        this.args.resource.set('country', country);
    }

    /** free-text area fields (other countries) */
    @action setArea(field, event) {
        this.args.resource.setProperties({ [field]: event.target.value });
    }

    /** Centre the pin on the ตำบล only when the place has no position yet; never move a pin the user set. */
    @action onAreaFilled({ lat, lng }) {
        if (this.args.resource.hasValidCoordinates || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
        if (typeof this.coordinatesInput?.updateCoordinates === 'function') this.coordinatesInput.updateCoordinates(lat, lng);
    }

    @action onAutocomplete(selected) {
        this.args.resource.setProperties({ ...selected });

        if (this.coordinatesInput && selected.location) {
            this.coordinatesInput.updateCoordinates(selected.location);
        }
    }
}
