import Component from '@glimmer/component';
import { inject as service } from '@ember/service';
import { htmlSafe } from '@ember/template';
import vehicleMotionState from '../../../utils/vehicle-motion-state';
import compassPoint from '../../../utils/compass-point';
import relativeAge from '../../../utils/relative-age';

const T = 'fleetops-ui.components.map.marker-card.driver';
const V = 'fleetops-ui.components.map.marker-card.vehicle';

function toNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

/**
 * Driver card: the live-map click popup and the dashboard Live Fleet widget popup, in the vehicle card's design
 * (fleetops-engine.css "Vehicle card" classes: theme tokens, Anuphan, Bootstrap Icons). Fields without a value are left out.
 *
 * @driver         a driver model or its index payload (name, phone, online, speed, heading, vehicle_name, meta...)
 * @onClose        shows the close button
 * @onOpenDetails  "View details" (the driver panel); hidden when not given
 */
export default class MapMarkerCardDriverComponent extends Component {
    @service intl;

    get driver() {
        return this.args.driver ?? {};
    }

    get name() {
        return this.driver.name ?? this.driver.public_id ?? '';
    }

    get code() {
        return this.driver.internal_id || this.driver.public_id || null;
    }

    get phone() {
        const phone = String(this.driver.phone ?? '').trim();
        return phone || null;
    }

    get online() {
        return this.driver.online === true || this.driver.online === 1 || this.driver.online === '1';
    }

    get speed() {
        return toNumber(this.driver.speed);
    }

    /** offline | moving | parked, the vehicle card's rule */
    get state() {
        return vehicleMotionState({ online: this.online, speed: this.speed });
    }

    get stateLabel() {
        return this.intl.t(`${V}.state-${this.state}`);
    }

    get updatedLabel() {
        const age = relativeAge(this.driver.last_seen_at ?? this.driver.updated_at ?? this.driver.updatedAt);
        if (!age) return null;
        return this.intl.t(`${V}.updated`, { age: this.intl.t(`${V}.age-${age.unit}`, { count: age.count }) });
    }

    get statusLabel() {
        return this.driver.meta?.status_label || null;
    }

    get speedValue() {
        return this.state === 'offline' || this.speed === null ? null : Math.round(this.speed);
    }

    get headingValue() {
        const heading = toNumber(this.driver.heading);
        return this.state === 'offline' || heading === null ? null : Math.round(((heading % 360) + 360) % 360);
    }

    get hasSpeed() {
        return this.speedValue !== null;
    }

    get hasHeading() {
        return this.headingValue !== null;
    }

    get compassLabel() {
        const point = compassPoint(this.headingValue);
        return point ? this.intl.t(`${V}.compass-${point}`) : null;
    }

    get arrowStyle() {
        // the arrow (bi-cursor-fill) is drawn pointing north-east (45 deg)
        return htmlSafe(`transform: rotate(${(this.headingValue ?? 0) - 45}deg)`);
    }

    get vehicleName() {
        return this.driver.vehicle_name || this.driver.vehicleName || null;
    }

    get currentOrder() {
        return this.driver.meta?.current_order_reference || null;
    }

    get assignedOrders() {
        const count = toNumber(this.driver.assigned_orders_count);
        return count ? this.intl.t(`${T}.assigned-orders`, { count }) : null;
    }

    get coordinatesLabel() {
        const [lng, lat] = (this.driver.location?.coordinates ?? []).map(Number);
        const ok = Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
        return ok ? `${lat.toFixed(4)}, ${lng.toFixed(4)}` : null;
    }
}
