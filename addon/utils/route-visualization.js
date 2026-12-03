import hasValidCoordinates from './has-valid-coordinates';
import escapeHtml from './escape-html';
import shortAddress from './short-address';
import orderStatusDisplay, { STATUS_LABEL_PREFIX } from './order-status-display';

const STOP_T = 'fleetops-ui.components.map.route-stop';

export function waypointToPlace(waypoint) {
    if (!waypoint) {
        return null;
    }

    return waypoint.place ?? waypoint;
}

export function endpointTrackingNumberUuid(payload, role) {
    if (!payload || !role) {
        return null;
    }

    return payload[`${role}_tracking_number_uuid`] ?? null;
}

export function waypointTrackingNumberUuid(waypoint) {
    return waypoint?.tracking_number_uuid ?? waypoint?.tracking_number?.uuid ?? waypoint?.trackingNumber?.uuid ?? null;
}

/**
 * The hover card of an order stop (phase 3 part 2): role (จุดรับ / จุดส่ง / จุดแวะ n), the order's tracking number
 * and status pill when known, the place name and a short address. Every value is escaped: names and addresses are
 * user data. Styles: fleetops-engine.css "Map tooltips and popups" (sc-stop-tip).
 *
 * @param {String} title  the stop's role label
 * @param {Object} place
 * @param {Object} [extra] { role, tracking, statusLabel, statusTone }
 */
export function buildPlaceAddressTooltip(title, place, extra = {}) {
    const role = extra.role ?? 'waypoint';
    const head = [
        `<span class="sc-stop-tip-role sc-stop-tip-role--${escapeHtml(role)}">${escapeHtml(title)}</span>`,
        extra.tracking ? `<span class="sc-stop-tip-tracking">${escapeHtml(extra.tracking)}</span>` : '',
        extra.statusLabel ? `<span class="sc-status-pill sc-status-pill--${escapeHtml(extra.statusTone ?? 'progress')}">${escapeHtml(extra.statusLabel)}</span>` : '',
    ].join('');

    if (!place) {
        return `<div class="sc-stop-tip"><div class="sc-stop-tip-head">${head}</div></div>`;
    }

    const name = String(place.name ?? '').trim();
    const address = shortAddress({ ...place, name: null });
    const full = String(place.address ?? '').trim();
    const lines = [
        name ? `<div class="sc-stop-tip-name">${escapeHtml(name)}</div>` : '',
        address && address !== name ? `<div class="sc-stop-tip-address">${escapeHtml(address)}</div>` : '',
        // places saved with only a one-line address (no street fields): show that, clamped to two lines
        !address && full && full !== name ? `<div class="sc-stop-tip-address">${escapeHtml(full)}</div>` : '',
    ].filter(Boolean);

    return `<div class="sc-stop-tip"><div class="sc-stop-tip-head">${head}</div>${lines.join('')}</div>`;
}

/** The stop's role label in the user's language (English without intl, as before). */
export function routePointTitle(routePoint, intl) {
    const role = routePoint?.role;
    const stopNumber = routePoint?.stopNumber ?? 1;
    if (intl?.t) {
        const key = ['pickup', 'dropoff', 'return'].includes(role) ? role : 'waypoint';
        return intl.t(`${STOP_T}.${key}`, { number: stopNumber });
    }
    return role === 'pickup' ? 'Pickup' : role === 'dropoff' ? 'Dropoff' : role === 'return' ? 'Return' : `Stop ${stopNumber}`;
}

/** Tracking number + status pill of the order a stop belongs to, when the caller has the order. */
function orderStopExtra(order, intl) {
    if (!order) return {};
    const tracking = order.tracking ?? order.tracking_number?.tracking_number ?? order.trackingNumber?.tracking_number ?? order.public_id ?? null;
    const status = orderStatusDisplay(order);
    const statusLabel = status.key && intl?.t ? intl.t(`${STATUS_LABEL_PREFIX}.${status.key}`) : status.fallbackLabel;
    return { tracking, statusLabel: status.code ? statusLabel : null, statusTone: status.tone };
}

export function buildRoutePointsFromPayload(payload) {
    if (!payload) {
        return [];
    }

    const points = [];
    const waypoints = payload.waypoints ?? [];

    if (hasValidCoordinates(payload.pickup)) {
        points.push({ role: 'pickup', place: payload.pickup, trackingNumberUuid: endpointTrackingNumberUuid(payload, 'pickup') });
    }

    waypoints.forEach((waypoint, index) => {
        const place = waypointToPlace(waypoint);

        if (hasValidCoordinates(place)) {
            points.push({ role: 'waypoint', place, stopNumber: index + 1, trackingNumberUuid: waypointTrackingNumberUuid(waypoint) });
        }
    });

    if (hasValidCoordinates(payload.dropoff)) {
        points.push({ role: 'dropoff', place: payload.dropoff, trackingNumberUuid: endpointTrackingNumberUuid(payload, 'dropoff') });
    }

    if (hasValidCoordinates(payload.return)) {
        points.push({ role: 'return', place: payload.return, trackingNumberUuid: endpointTrackingNumberUuid(payload, 'return') });
    }

    return points;
}

export function buildServiceStopsFromPayload(payload) {
    if (!payload) {
        return [];
    }

    const stops = [];
    const waypoints = payload.waypoints ?? [];

    if (payload.pickup) {
        stops.push({ role: 'pickup', place: payload.pickup, trackingNumberUuid: endpointTrackingNumberUuid(payload, 'pickup') });
    }

    waypoints.forEach((waypoint, index) => {
        const place = waypointToPlace(waypoint);

        if (place) {
            stops.push({ role: 'waypoint', place, stopNumber: index + 1, trackingNumberUuid: waypointTrackingNumberUuid(waypoint) });
        }
    });

    if (payload.dropoff) {
        stops.push({ role: 'dropoff', place: payload.dropoff, trackingNumberUuid: endpointTrackingNumberUuid(payload, 'dropoff') });
    }

    if (payload.return) {
        stops.push({ role: 'return', place: payload.return, trackingNumberUuid: endpointTrackingNumberUuid(payload, 'return') });
    }

    return stops;
}

export function describeRoutePoint(routePoint, routeColor) {
    const role = routePoint?.role;
    const stopNumber = routePoint?.stopNumber ?? 1;
    const label = role === 'pickup' ? 'P' : role === 'dropoff' ? 'D' : role === 'return' ? 'R' : String(stopNumber);
    const markerColor = role === 'pickup' ? '#22C55E' : role === 'dropoff' ? '#EF4444' : role === 'return' ? '#F97316' : routeColor;
    const title = role === 'pickup' ? 'Pickup' : role === 'dropoff' ? 'Dropoff' : role === 'return' ? 'Return' : `Stop ${stopNumber}`;

    return {
        label,
        markerColor,
        title,
    };
}

/**
 * @param {Object} routePoint
 * @param {String} routeColor
 * @param {Object} [options] { intl, order (tracking number + status pill in the tooltip), zIndexOffset, tooltipOptions }
 */
export function buildRoutePointMarkerPresentation(routePoint, routeColor, options = {}) {
    const role = routePoint?.role;
    const place = routePoint?.place;
    const { label, markerColor } = describeRoutePoint(routePoint, routeColor);
    const title = routePointTitle(routePoint, options.intl);
    const zIndexOffset = role === 'pickup' ? 2200 : role === 'dropoff' ? 2100 : role === 'return' ? 2000 : 1800;

    return {
        waypointLabel: label,
        waypointColor: markerColor,
        title,
        zIndexOffset: options.zIndexOffset ?? zIndexOffset,
        tooltip: buildPlaceAddressTooltip(title, place, { role: role ?? 'waypoint', ...orderStopExtra(options.order, options.intl) }),
        tooltipOptions: {
            direction: 'top',
            offset: [0, -20],
            opacity: 1,
            className: 'sc-map-tip sc-map-tip--card fleetops-waypoint-tooltip',
            html: true,
            ...(options.tooltipOptions ?? {}),
        },
    };
}
