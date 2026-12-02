import Component from '@glimmer/component';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { ORDER_FILTERS } from '../../services/order-list-overlay';

/**
 * Routes whose panel opens on the right of the live map, over the order list.
 */
export const PANEL_ROUTES = /^console\.fleet-ops\.operations\.orders\.index\.(details|new|edit)(\.|$)|^operations\.orders\.index\.(details|new|edit)(\.|$)/;

/**
 * The order list renders a card for every active and unassigned order and every driver's jobs:
 * close to 9,000 elements for 40 orders. It stays in the page while another panel covers it
 * (an order's details, a new order), and every data update during page load rendered it again,
 * for several seconds each time. So the list is only rendered while it can be seen.
 */
export function isOrderListVisible(isOpen, routeName) {
    return Boolean(isOpen) && !PANEL_ROUTES.test(String(routeName ?? ''));
}

const pointOf = (place) => {
    const coordinates = place?.location?.coordinates;
    if (Array.isArray(coordinates) && coordinates.length >= 2) {
        const [lng, lat] = coordinates.map(Number);
        if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)) return [lat, lng];
    }
    return null;
};

/**
 * The live map's order panel (docs/ui-mockups/orders.png): search, "+ Create" menu and close; the filter pills
 * (server-side, remembered in the URL); a selection bar; one card per order (Map::OrderListOverlay::Order), 30
 * per page with "load more"; the fleets with their drivers' jobs below.
 */
export default class MapOrderListOverlayComponent extends Component {
    @service('order-list-overlay') overlay;
    @service fleetActions;
    @service orderActions;
    @service hostRouter;
    @service mapManager;
    @service intl;

    filters = ORDER_FILTERS;

    get isListVisible() {
        return isOrderListVisible(this.overlay.isOpen, this.hostRouter?.currentRouteName);
    }

    get filterPills() {
        return this.filters.map((filter) => ({
            filter,
            label: this.intl.t(`fleetops-ui.components.map.order-list-overlay.filter-${filter}`),
            count: this.overlay.filterCounts?.[filter] ?? 0,
            isSelected: this.overlay.filter === filter,
        }));
    }

    get selectedCount() {
        return this.overlay.selectedOrders.length;
    }

    @action onSearchInput(event) {
        return this.overlay.setSearch(event?.target?.value ?? '');
    }

    @action selectFilter(filter) {
        this.overlay.clearSelection();
        return this.overlay.setFilter(filter);
    }

    @action openOrder(order) {
        return this.orderActions.transition.view(order);
    }

    @action createOrder() {
        return this.orderActions.transition.create();
    }

    @action createFleet() {
        return this.fleetActions.modal.create();
    }

    @action assignDriver(order) {
        return this.orderActions.assignDriver(order);
    }

    /** Fit the map to the order's pickup, dropoff and driver, clear of the panel. */
    @action showOnMap(order) {
        const payload = order?.payload;
        const stops = payload?.isMultiDrop ? [payload.firstWaypoint, payload.lastWaypoint] : [payload?.pickup, payload?.dropoff];
        const points = [...stops, order?.driver_assigned].map(pointOf).filter(Boolean);
        if (points.length === 0) return;
        const panelWidth = Number(this.overlay.width) || 400;
        if (points.length === 1) {
            return this.mapManager.flyTo?.(points[0][0], points[0][1], 15, { animate: true });
        }
        return this.mapManager.fitBounds?.(points, { paddingTopLeft: [40, 40], paddingBottomRight: [panelWidth + 40, 40], maxZoom: 15, animate: true });
    }

    @action cancelSelected() {
        const selected = [...this.overlay.selectedOrders];
        return this.orderActions.bulkCancel(selected, { onSuccess: () => this.#afterBulk() });
    }

    @action deleteSelected() {
        const selected = [...this.overlay.selectedOrders];
        return this.orderActions.bulkDelete(selected, { onSuccess: () => this.#afterBulk() });
    }

    #afterBulk() {
        this.overlay.clearSelection();
        return this.overlay.reloadList.perform();
    }
}
