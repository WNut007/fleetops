import Component from '@glimmer/component';
import { action } from '@ember/object';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { htmlSafe } from '@ember/template';
import orderStatusDisplay, { STATUS_LABEL_PREFIX } from '../../../utils/order-status-display';
import shortAddress from '../../../utils/short-address';
import gpsStaleness from '../../../utils/gps-staleness';

const T = 'fleetops-ui.components.map.order-list-overlay.order';

/**
 * One order in the live map's order panel (mockup docs/ui-mockups/orders.png): checkbox, number, tracking, status
 * pill; pickup -> progress -> dropoff; driver (or "no driver · assign") with the GPS chip; expanded: customer,
 * phone, show on map, details. Theme tokens only (fleetops-engine.css "Order panel").
 *
 * Progress comes from the order's tracker data (orders/{id}/tracker), loaded once when the card scrolls into view
 * as before; until then, or when the tracker has no progress, the bar is hidden.
 */
export default class MapOrderListOverlayOrderComponent extends Component {
    @service intl;
    @tracked trackerDataLoaded = false;
    observer = null;

    get order() {
        return this.args.order;
    }

    get status() {
        return orderStatusDisplay(this.order);
    }

    get statusLabel() {
        const { key, fallbackLabel, code } = this.status;
        return key ? this.intl.t(`${STATUS_LABEL_PREFIX}.${key}`) : (fallbackLabel ?? code);
    }

    get payload() {
        return this.order?.payload;
    }

    get pickup() {
        const payload = this.payload;
        return payload?.isMultiDrop ? payload.firstWaypoint : payload?.pickup;
    }

    get dropoff() {
        const payload = this.payload;
        return payload?.isMultiDrop ? payload.lastWaypoint : payload?.dropoff;
    }

    get pickupText() {
        return shortAddress(this.pickup);
    }

    get dropoffText() {
        return shortAddress(this.dropoff);
    }

    /** 0-100 from the tracker, or null (bar hidden) */
    get progress() {
        const raw = this.order?.tracker_data?.progress?.percentage;
        if (raw === null || raw === undefined || raw === '') return null;
        const value = Number(raw);
        return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null;
    }

    get hasProgress() {
        return this.progress !== null;
    }

    get progressStyle() {
        return htmlSafe(`width: ${this.progress ?? 0}%`);
    }

    get truckStyle() {
        return htmlSafe(`left: ${this.progress ?? 0}%`);
    }

    get driver() {
        const driver = this.order?.driver_assigned;
        return driver && (driver.id || driver.name) ? driver : null;
    }

    get driverInitial() {
        return (
            String(this.driver?.name ?? '')
                .trim()
                .charAt(0) || '?'
        );
    }

    get driverStateLabel() {
        return this.intl.t(`${T}.driver-${this.driver?.online ? 'online' : 'offline'}`);
    }

    /** The "GPS not updated <duration>" chip: same rule as the server's gps_stale filter. */
    get gpsStale() {
        if (!this.driver) return null;
        const stale = gpsStaleness(this.driver, this.args.staleAfterSeconds ?? 300);
        if (!stale) return null;
        const duration = this.intl.t(`${T}.duration-${stale.unit}`, { count: stale.count });
        return this.intl.t(`${T}.gps-not-updated`, { duration });
    }

    get customerName() {
        return this.order?.customer?.name || null;
    }

    get customerPhone() {
        return this.order?.customer?.phone || null;
    }

    @action toggleSelect(event) {
        event?.stopPropagation?.();
        this.args.onToggleSelect?.(this.order);
    }

    @action toggleExpand(event) {
        event?.stopPropagation?.();
        this.args.onToggleExpand?.(this.order);
    }

    /** A click on the card (not on one of its controls) expands or collapses it. */
    @action onCardClick(event) {
        if (event?.target?.closest?.('button, a, input, label')) return;
        this.args.onToggleExpand?.(this.order);
    }

    @action onDoubleClick(event) {
        if (event?.target?.closest?.('button, a, input, label')) return;
        this.args.onOpen?.(this.order);
    }

    @action call(handler, event) {
        event?.stopPropagation?.();
        if (typeof handler === 'function') handler(this.order);
    }

    @action onMouseEnter() {
        this.args.onMouseEnter?.(this.order);
    }

    @action onMouseLeave() {
        this.args.onMouseLeave?.(this.order);
    }

    @action setupIntersectionObserver(element) {
        if (typeof IntersectionObserver === 'undefined') return;
        this.observer = new IntersectionObserver(
            (entries) => {
                entries.forEach((entry) => {
                    if (entry.isIntersecting && !this.trackerDataLoaded) {
                        this.loadTrackerData();
                    }
                });
            },
            { root: null, rootMargin: '50px', threshold: 0.1 }
        );
        this.observer.observe(element);
    }

    loadTrackerData() {
        const order = this.order;
        if (order && typeof order.loadTrackerData === 'function' && !this.trackerDataLoaded) {
            this.trackerDataLoaded = true;
            order.loadTrackerData()?.catch?.(() => {});
        }
    }

    willDestroy() {
        super.willDestroy(...arguments);
        this.observer?.disconnect();
        this.observer = null;
    }
}
