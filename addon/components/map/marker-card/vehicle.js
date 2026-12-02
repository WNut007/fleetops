import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { task } from 'ember-concurrency';
import { htmlSafe } from '@ember/template';
import vehicleMotionState from '../../../utils/vehicle-motion-state';
import compassPoint from '../../../utils/compass-point';
import relativeAge from '../../../utils/relative-age';

const NEAR_PLACE_METERS = 2000;
const T = 'fleetops-ui.components.map.marker-card.vehicle';

function coordinatesOf(record) {
    if (!record) return null;
    const lat = Number(record.latitude ?? record.lat ?? record.location?.coordinates?.[1] ?? record.location?.lat);
    const lng = Number(record.longitude ?? record.lng ?? record.location?.coordinates?.[0] ?? record.location?.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0) ? { lat, lng } : null;
}

function distanceMeters(a, b) {
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad;
    const dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

/**
 * Vehicle card of the live map (click popup) and its hover tooltip; also the dashboard Live Fleet widget.
 * Theme tokens + Anuphan (styles: fleetops-engine.css "Vehicle card"), Phosphor icons.
 *
 * @vehicle   the live-map record (vehicle model or index payload)
 * @variant   "popup" (default: loads the card details once, shows close + footer actions) | "tooltip"
 * @places    places already loaded on the map, for "near <place>" (no geocoding)
 * @onClose @onFollow @isFollowing @onHistory @onOpenDetails @onOpenOrder  popup actions; a footer button is
 *            hidden when its action is not given.
 */
export default class MapMarkerCardVehicleComponent extends Component {
    @service fetch;
    @service intl;
    @tracked details = null;

    constructor() {
        super(...arguments);
        if (this.isPopup && this.vehicleId) {
            this.load.perform();
        }
    }

    get isPopup() {
        return (this.args.variant ?? 'popup') !== 'tooltip';
    }

    get vehicle() {
        return this.args.vehicle ?? {};
    }

    get vehicleId() {
        return this.vehicle.public_id ?? this.vehicle.uuid ?? this.vehicle.id ?? null;
    }

    get name() {
        return this.vehicle.displayName ?? this.vehicle.display_name ?? this.vehicle.name ?? this.vehicle.public_id;
    }

    get plate() {
        return this.vehicle.plate_number ?? this.vehicle.internal_id ?? null;
    }

    get modelLine() {
        const parts = [this.vehicle.make, this.vehicle.model].filter((part) => part && String(part).trim());
        return parts.length ? parts.join(' ') : null;
    }

    get speed() {
        const speed = this.details?.speed ?? this.vehicle.speed;
        return speed === null || speed === undefined || speed === '' ? null : Number(speed);
    }

    get heading() {
        const heading = this.details?.heading ?? this.vehicle.heading;
        return heading === null || heading === undefined || heading === '' ? null : Number(heading);
    }

    /** offline | moving | parked (utils/vehicle-motion-state, the vehicle table's rule) */
    get state() {
        return vehicleMotionState({ online: this.vehicle.online, speed: this.speed });
    }

    get stateLabel() {
        return this.intl.t(`${T}.state-${this.state}`);
    }

    get updatedLabel() {
        const age = relativeAge(this.details?.last_seen_at ?? this.vehicle.updated_at ?? this.vehicle.updatedAt);
        if (!age) return null;
        const ageText = this.intl.t(`${T}.age-${age.unit}`, { count: age.count });
        return this.intl.t(`${T}.updated`, { age: ageText });
    }

    get isOffline() {
        return this.state === 'offline';
    }

    /** Speed / heading are only meaningful while the vehicle reports. */
    get speedValue() {
        return this.isOffline || this.speed === null || !Number.isFinite(this.speed) ? null : Math.round(this.speed);
    }

    get headingValue() {
        return this.isOffline || this.heading === null || !Number.isFinite(this.heading) ? null : Math.round(((this.heading % 360) + 360) % 360);
    }

    get hasSpeed() {
        return this.speedValue !== null;
    }

    get hasHeading() {
        return this.headingValue !== null;
    }

    get compassLabel() {
        const point = compassPoint(this.headingValue);
        return point ? this.intl.t(`${T}.compass-${point}`) : null;
    }

    get arrowStyle() {
        // navigation-arrow points north-west (-45 deg) in the Phosphor drawing
        return htmlSafe(`transform: rotate(${(this.headingValue ?? 0) + 45}deg)`);
    }

    get driver() {
        if (this.details) return this.details.driver;
        const name = this.vehicle.driver_name ?? this.vehicle.driverName;
        return name ? { name, phone: null, online: null } : null;
    }

    get driverInitial() {
        return (
            String(this.driver?.name ?? '')
                .trim()
                .charAt(0) || '?'
        );
    }

    get driverStateLabel() {
        if (this.driver?.online === null || this.driver?.online === undefined) return null;
        const state = this.intl.t(`${T}.driver-${this.driver.online ? 'online' : 'offline'}`);
        return this.intl.t(`${T}.driver-role`, { state });
    }

    get currentOrder() {
        if (this.details) return this.details.current_order;
        const reference = this.vehicle.meta?.current_order_reference;
        return reference ? { tracking: reference, id: null, destination: null } : null;
    }

    get destinationLine() {
        const destination = this.currentOrder?.destination;
        if (!destination) return null;
        const place = [destination.name || destination.street1, destination.district].filter(Boolean).join(' · ');
        return place ? this.intl.t(`${T}.deliver-to`, { place }) : null;
    }

    get coordinates() {
        return coordinatesOf(this.vehicle);
    }

    get coordinatesLabel() {
        const c = this.coordinates;
        return c ? `${c.lat.toFixed(4)}, ${c.lng.toFixed(4)}` : null;
    }

    /** Nearest place already loaded on the map, within 2 km. */
    get nearPlace() {
        const here = this.coordinates;
        const places = this.args.places;
        if (!here || !places?.length) return null;
        let best = null;
        for (const place of places) {
            const at = coordinatesOf(place);
            if (!at) continue;
            const meters = distanceMeters(here, at);
            if (meters <= NEAR_PLACE_METERS && (!best || meters < best.meters)) {
                best = { meters, name: place.name ?? place.address };
            }
        }
        return best?.name ? this.intl.t(`${T}.near`, { place: best.name }) : null;
    }

    get trailers() {
        return (this.details?.trailers ?? this.vehicle.trailers ?? []).map((t) => ({ name: t.name ?? t.display_name ?? t.displayName ?? t.public_id })).filter((t) => t.name);
    }

    get devices() {
        return this.details?.devices ?? this.vehicle.devices ?? [];
    }

    /** One GPS chip: online when any device reports online; hidden without devices. */
    get gpsChip() {
        if (!this.devices.length) return null;
        const online = this.devices.some((device) => device.online === true || device.status === 'online' || device.status === 'active');
        return { online, label: this.intl.t(`${T}.gps-${online ? 'online' : 'offline'}`) };
    }

    get hasChips() {
        return this.trailers.length > 0 || Boolean(this.gpsChip);
    }

    @task *load() {
        try {
            this.details = yield this.fetch.get(`vehicles/${this.vehicleId}/card`);
        } catch {
            // the card still shows what the live map already knows
            this.details = null;
        }
    }
}
