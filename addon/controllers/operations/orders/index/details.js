import Controller, { inject as controller } from '@ember/controller';
import { getOwner } from '@ember/application';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { isArray } from '@ember/array';
import { task } from 'ember-concurrency';
import { colorForId, routeColorForStatus, routeStyleForStatus } from '../../../../utils/route-colors';
import { hasInstallationSteps } from '../../../../utils/order-installations';
import { buildRoutePointMarkerPresentation, buildRoutePointsFromPayload } from '../../../../utils/route-visualization';

export default class OperationsOrdersIndexDetailsController extends Controller {
    @service intl;
    @controller('operations.orders.index') index;
    @service('universe/menu-service') menuService;
    @service orderActions;
    @service orderSocketEvents;
    @service mapManager;
    @service leafletLayerVisibilityManager;
    @service hostRouter;
    @service universe;
    @service sidebar;
    @service orderPresentation;
    @service abilities;
    @tracked routingControl;
    @tracked routingCompleted = false;
    @tracked realtimeOrderPublicId = null;
    @tracked proofReloadToken = 0;

    get routePoints() {
        return buildRoutePointsFromPayload(this.model?.payload);
    }

    get routeMarkerFactory() {
        const routeColor = colorForId(this.model.public_id ?? this.model.id ?? 'order-route');

        return (_waypoint, index) => {
            return buildRoutePointMarkerPresentation(this.routePoints[index], routeColor, { intl: this.intl, order: this.model });
        };
    }

    get routeMarkerWaypoints() {
        return this.routePoints.map(({ place }) => [place.latitude, place.longitude]);
    }

    get routeStatus() {
        return this.model.status ?? 'created';
    }

    get routePolylineOptions() {
        const color = routeColorForStatus(this.routeStatus);
        const styles = routeStyleForStatus(this.routeStatus, color);

        return {
            color,
            weight: styles.at(-1)?.weight ?? 4,
            opacity: styles.at(-1)?.opacity ?? 0.85,
            styles,
        };
    }

    get routeControlTag() {
        return this.model?.public_id ? `order-details:${this.model.public_id}` : null;
    }

    get routingControlOptions() {
        return {
            tag: this.routeControlTag,
            color: this.routePolylineOptions.color,
            status: this.routeStatus,
            markerWaypoints: this.routeMarkerWaypoints,
            polylineOptions: this.routePolylineOptions,
            createMarker: this.routeMarkerFactory,
            onRouteFound: this.handleRoutingComplete,
            onRoutingError: this.handleRoutingComplete,
        };
    }

    get tabs() {
        const registeredTabs = this.menuService.getMenuItems('fleet-ops:component:order:details');
        return [
            {
                route: 'operations.orders.index.details.index',
                // Pass the order explicitly: without it the link's href is generated from whatever
                // transition is in flight, and leaving for a shallower route throws in the router.
                model: this.model?.public_id,
                label: this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.overview'),
                icon: 'folder-open',
            },
            ...(hasInstallationSteps(this.model?.order_config)
                ? [{ route: 'operations.orders.index.details.installation', model: this.model?.public_id, label: this.intl.t('installation.tab'), icon: 'wrench' }]
                : []),
            ...(isArray(registeredTabs) ? registeredTabs : []).map((tab) => this.translatedTab(tab)),
        ];
    }

    /**
     * Tabs other engines register (Ledger "Invoice") carry an English title fixed at boot, before the user's
     * locale is known: a known slug is labelled from this engine's translations at render time instead.
     */
    translatedTab(tab) {
        const key = `fleetops-ui.js.controllers.operations.orders.index.details.tab-${tab?.slug}`;
        if (!tab?.slug || !this.intl.exists(key)) {
            return tab;
        }
        const copy = Object.assign(Object.create(Object.getPrototypeOf(tab)), tab);
        copy.label = this.intl.t(key);
        return copy;
    }

    /** True when the order reached a terminal activity (default or configured lifecycle). */
    get isClosed() {
        const status = this.model.status;
        const lifecycle = this.model.order_config?.meta?.lifecycle;
        if (!lifecycle) {
            return status === 'canceled';
        }

        // Matches OrderConfig::getTerminalActivityCodes(): `terminal` plus the configured completed and canceled codes.
        const terminal = [...(Array.isArray(lifecycle.terminal) ? lifecycle.terminal : []), lifecycle.completed, lifecycle.canceled].filter(Boolean);
        return status === 'canceled' || terminal.includes(status);
    }

    get actionButtons() {
        const isHidden = (id) => this.orderPresentation.isHidden(this.model, 'actions', id);
        // Part 10 (7 Dec): actions the user may do but not on this order right now stay disabled, with the reason.
        const closedReason = this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.disabled-closed');
        const driverDisabled = this.model.has_driver_assigned ? !this.model.hasActiveStatus || !this.model.driver_assigned : !this.model.hasActiveStatus;

        return [
            {
                items: [
                    {
                        id: 'edit-order-details',
                        text: this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.edit-details'),
                        icon: 'pencil',
                        disabled: this.isClosed,
                        disabledReason: closedReason,
                        permission: 'fleet-ops update order',
                        fn: () => this.orderActions.editOrderDetails(this.model),
                    },
                    {
                        id: 'update-activity',
                        text: this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.update-activity'),
                        icon: 'signal',
                        disabled: this.isClosed,
                        disabledReason: closedReason,
                        permission: 'fleet-ops update order',
                        fn: () =>
                            this.orderActions.updateActivity(this.model, {
                                onFinish: this.handleActivityModalFinish,
                            }),
                    },
                    {
                        id: this.model.has_driver_assigned ? 'unassign-driver' : 'assign-driver',
                        text: this.model.has_driver_assigned
                            ? this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.unassign-driver')
                            : this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.assign-driver'),
                        icon: this.model.has_driver_assigned ? 'user-xmark' : 'edit',
                        permission: 'fleet-ops assign-driver-for order',
                        disabled: driverDisabled,
                        disabledReason: this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.disabled-not-active'),
                        fn: () => (this.model.has_driver_assigned ? this.orderActions.unassignDriver(this.model) : this.orderActions.assignDriver(this.model)),
                    },
                    {
                        id: 'view-label',
                        text: this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.view-order-label'),
                        icon: 'file-invoice',
                        permission: 'fleet-ops view order',
                        fn: () => this.orderActions.viewLabel(this.model),
                    },
                    {
                        separator: true,
                    },
                    {
                        id: 'listen-to-socket-channel',
                        text: this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.listen-to-socket-channel'),
                        icon: 'headphones',
                        fn: () => this.hostRouter.transitionTo('console.developers.sockets.view', `order.${this.model.public_id}`),
                    },
                    {
                        id: 'view-metadata',
                        text: this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.view-metadata'),
                        icon: 'table',
                        fn: () => this.orderActions.viewMetadata(this.model),
                    },
                    {
                        separator: true,
                    },
                    {
                        id: 'cancel',
                        text: this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.cancel-order'),
                        icon: 'ban',
                        class: 'text-danger',
                        disabled: this.isClosed,
                        disabledReason: closedReason,
                        permission: 'fleet-ops cancel order',
                        fn: () => this.orderActions.cancel(this.model),
                    },
                    {
                        id: 'delete',
                        text: this.intl.t('fleetops-ui.js.controllers.operations.orders.index.details.delete-order'),
                        icon: 'trash',
                        class: 'text-danger',
                        permission: 'fleet-ops delete order',
                        fn: () =>
                            this.orderActions.delete(this.model, {
                                taskOptions: {
                                    callback: () => {
                                        this.hostRouter.transitionTo('console.fleet-ops.operations.orders.index');
                                    },
                                },
                            }),
                    },
                ]
                    .filter(Boolean)
                    .filter((item) => !item.id || !isHidden(item.id))
                    .filter((item, index, items) => !(item.separator && (index === 0 || items[index - 1]?.separator))),
            },
        ].map((actionButton) => ({ ...actionButton, items: this.permittedMenuItems(actionButton.items) }));
    }

    /**
     * The panel header dropdown renders `items` as-is and ignores `permission`, so items the
     * user is not permitted to use are removed here, along with any separators left dangling.
     */
    permittedMenuItems(items = []) {
        const permitted = items.filter((item) => !item.permission || this.abilities.can(item.permission));
        const result = permitted.reduce((list, item) => {
            if (item.separator && (list.length === 0 || list[list.length - 1].separator)) {
                return list;
            }

            list.push(item);
            return list;
        }, []);

        if (result.length && result[result.length - 1].separator) {
            result.pop();
        }

        return result;
    }

    @action handleActivityModalFinish(options) {
        this.refresh.perform();

        if (options?.proofCreated) {
            this.proofReloadToken++;
        }
    }

    @task *refresh() {
        yield this.refreshDetails();
    }

    /**
     * Reload only the order details route. A bare `hostRouter.refresh()` re-runs every route
     * from the application down (console, the engine's application `beforeModel`, the orders
     * list), so a socket event during navigation leaves a slow refresh in flight.
     */
    async refreshDetails() {
        try {
            await getOwner(this).lookup('route:operations.orders.index.details').refresh();
        } catch (error) {
            // A refresh superseded by a newer transition is expected, not an error.
            if (error?.name !== 'TransitionAborted') {
                throw error;
            }
        }
    }

    handleRoutingComplete = () => {
        this.routingCompleted = true;
    };

    async setupRealtime() {
        const currentOrderPublicId = this.model?.public_id;
        if (!currentOrderPublicId) {
            return;
        }

        if (this.realtimeOrderPublicId && this.realtimeOrderPublicId !== currentOrderPublicId) {
            this.orderSocketEvents.stop({ public_id: this.realtimeOrderPublicId });
        }

        this.realtimeOrderPublicId = currentOrderPublicId;

        this.orderSocketEvents.start(
            this.model,
            async (_msg, { reloadable }) => {
                if (reloadable) {
                    await this.refreshDetails();
                }
            },
            { debounceMs: 250 }
        );
    }

    async syncRoutingControl() {
        this.routingCompleted = false;
        this.teardownRoutingControls();

        this.routingControl = await this.mapManager.addRoutingControl(this.model.routeWaypoints, this.routingControlOptions);

        if (!this.routingControl) {
            this.routingCompleted = true;
        }
    }

    syncMapContext() {
        this.leafletLayerVisibilityManager.hideCategory('drivers');
        this.leafletLayerVisibilityManager.showModelLayer(this.model.driver_assigned);
    }

    async showOnMap() {
        await this.syncRoutingControl();
        this.syncMapContext();
    }

    teardownRoutingControls() {
        if (this.routeControlTag) {
            this.mapManager.clearRoutingControlsByTag(this.routeControlTag);
        } else if (this.routingControl) {
            this.mapManager.removeRoutingControl(this.routingControl);
        }

        this.routingControl = undefined;
        this.routingCompleted = false;
    }

    teardownRealtime() {
        this.index.onMapShown = null;
        if (this.realtimeOrderPublicId) {
            this.orderSocketEvents.stop({ public_id: this.realtimeOrderPublicId });
            this.realtimeOrderPublicId = null;
        }
    }

    async setupDetailsSession() {
        // opened from the table: the pane stands beside the table; the route is drawn when the map is shown
        const besideTable = this.index.layout === 'table';
        this.index.onMapShown = besideTable ? () => this.showOnMap() : null;
        if (!besideTable) this.index.changeLayout('map');
        await this.setupRealtime();
        if (!besideTable) await this.showOnMap();
    }
}
