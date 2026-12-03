import Component from '@glimmer/component';
import shortAddress from '../../../utils/short-address';
import smartHumanize from '@fleetbase/ember-ui/utils/smart-humanize';

function coordinatesOf(place) {
    const lat = Number(place?.latitude ?? place?.location?.coordinates?.[1]);
    const lng = Number(place?.longitude ?? place?.location?.coordinates?.[0]);
    return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) ? { lat, lng } : null;
}

/**
 * Place card: the live-map click popup on a place marker, in the vehicle card's design (fleetops-engine.css
 * "Vehicle card" classes). Fields without a value are left out.
 *
 * @place          a place model or its index payload
 * @onClose        shows the close button
 * @onZoom         "Zoom" in the footer; hidden when not given
 * @onOpenDetails  "View details" (the place panel); hidden when not given
 */
export default class MapMarkerCardPlaceComponent extends Component {
    get place() {
        return this.args.place ?? {};
    }

    get name() {
        return this.place.name || this.place.street1 || this.place.address || this.place.public_id || '';
    }

    get typeLabel() {
        const type = String(this.place.type ?? '').trim();
        return type && type !== 'place' ? smartHumanize(type) : null;
    }

    /** Street + district (the name is already the title), at most two lines. */
    get shortAddress() {
        const short = shortAddress({ ...this.place, name: null });
        return short && short !== this.name ? short : null;
    }

    get fullAddress() {
        const address = String(this.place.address ?? '').trim();
        return address && address !== this.shortAddress && address !== this.name ? address : null;
    }

    get coordinatesLabel() {
        const c = coordinatesOf(this.place);
        return c ? `${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}` : null;
    }

    get phone() {
        const phone = String(this.place.phone ?? '').trim();
        return phone || null;
    }

    get vendorName() {
        return this.place.vendor_name || null;
    }

    get hasChips() {
        return Boolean(this.phone || this.vendorName);
    }
}
