import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';

export default class PlaceFormComponent extends Component {
    @service thaiAddress;
    @tracked coordinatesInput;
    @tracked postcodeChoices = [];
    @tracked autofilled = false;

    @action async onPostcodeInput(event) {
        const value = event.target.value.trim();
        const resource = this.args.resource;
        resource.set('postal_code', value);
        this.postcodeChoices = [];
        const { fill, choices } = await this.thaiAddress.resolvePostcode(value, { country: resource.country, tambon: resource.neighborhood });
        if (fill) return this.applyAddress(fill);
        this.postcodeChoices = choices;
    }

    @action applyAddress(entry) {
        this.args.resource.setProperties(this.thaiAddress.placeFields(entry));
        this.postcodeChoices = [];
        this.autofilled = true;
    }

    @action onAutocomplete(selected) {
        this.args.resource.setProperties({ ...selected });

        if (this.coordinatesInput && selected.location) {
            this.coordinatesInput.updateCoordinates(selected.location);
        }
    }
}
