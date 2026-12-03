import { buildRoutePointMarkerPresentation } from './route-visualization';
import { routeColorForStatus, waypointIconHtml } from './route-colors';

const validPoint = (point) => Array.isArray(point) && point.length >= 2 && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1]));

/**
 * Route points of an order from the live search (LiveSearch::stops): { role, stopNumber, place, latLng }, in stop order.
 */
export function searchOrderRoutePoints(order) {
    return (order?.stops ?? [])
        .filter((stop) => validPoint(stop?.location))
        .map((stop) => ({
            role: stop.role,
            stopNumber: stop.number ?? 1,
            place: stop,
            latLng: [Number(stop.location[0]), Number(stop.location[1])],
        }));
}

/**
 * The stops of an order picked in the live map search: the order's stop markers (P / 1 / 2 / D, with the stop
 * tooltip of every order map) joined by a dashed line in stop order, coloured by the order's status. Straight lines,
 * not a road route: the live map draws it without the routing service.
 *
 * @return {{ layer, bounds: Array<[lat, lng]> } | null}
 */
export default function buildSearchRouteLayer(L, order, { intl } = {}) {
    const points = searchOrderRoutePoints(order);
    if (!L || points.length === 0) return null;

    const color = routeColorForStatus(order.status);
    const group = L.layerGroup();
    const orderInfo = { tracking: order.tracking ?? order.id, status: order.status, driver_assigned_uuid: order.driver_uuid };

    if (points.length > 1) {
        L.polyline(
            points.map((point) => point.latLng),
            { color, weight: 4, opacity: 0.85, dashArray: '8 8', interactive: false, className: 'sc-search-route-line' }
        ).addTo(group);
    }

    for (const point of points) {
        const presentation = buildRoutePointMarkerPresentation(point, color, { intl, order: orderInfo });
        L.marker(point.latLng, {
            icon: L.divIcon({
                className: 'fleetops-waypoint-marker sc-search-route-stop',
                html: waypointIconHtml(presentation.waypointLabel, presentation.waypointColor),
                iconSize: [32, 32],
                iconAnchor: [16, 16],
            }),
            alt: presentation.title,
            keyboard: false,
            zIndexOffset: presentation.zIndexOffset,
        })
            .bindTooltip(presentation.tooltip, presentation.tooltipOptions)
            .addTo(group);
    }

    const bounds = points.map((point) => point.latLng);
    if (validPoint(order.vehicle?.location)) bounds.push(order.vehicle.location.map(Number));

    return { layer: group, bounds };
}
