import Component from '@glimmer/component';

/** PowerSelect selected item for Order::PlaceField (@option = the place). */
export default class OrderPlaceFieldSelectedComponent extends Component {
    get place() {
        return this.args.option ?? this.args.select?.selected ?? null;
    }

    get name() {
        return this.place?.name || this.place?.street1 || '';
    }

    /** the address without the name when the name already starts it */
    get address() {
        const place = this.place;
        if (!place) return '';
        // no country in the line (§F26: never "THAILAND")
        const address = String(place.address ?? [place.street1, place.neighborhood, place.city, place.province, place.postal_code].filter(Boolean).join(' '))
            .replace(/[,\s]*(THAILAND|Thailand|ประเทศไทย|ไทย)\s*$/u, '')
            .trim();
        return address && address !== this.name ? address : '';
    }

    get full() {
        return [this.name, this.address].filter(Boolean).join(' · ');
    }
}
