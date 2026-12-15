import Route from '@ember/routing/route';
import { inject as service } from '@ember/service';

/**
 * OperationsSchedulerIndexRoute
 *
 * Responsibilities:
 *   1. Access control — redirect if the user cannot list orders.
 *   2. Initial data loading — today's scheduled orders, the first unscheduled orders and the drivers, in parallel.
 *   3. Socket subscription lifecycle — delegate to the controller.
 *
 * All post-load logic (filtering, event mapping, conflict detection) lives
 * in the controller and the SchedulingService.
 */
/** The API returns at most this many records per page, whatever `limit` asks for. */
export const ORDERS_PER_PAGE = 100;

/** Orders per page of the "not scheduled" list beside the timeline. */
export const UNSCHEDULED_PER_PAGE = 30;

const ORDER_QUERY = {
    status: ['created', 'dispatched', 'active'],
    with: ['payload', 'driverAssigned.vehicle'],
};

const toRecords = (batch) => (batch?.toArray ? batch.toArray() : Array.from(batch ?? []));

/** Every active order scheduled from `start` up to (not including) `end`, both true instants. */
export async function loadScheduledOrders(store, start, end, { perPage = ORDERS_PER_PAGE } = {}) {
    const scheduled_at = `${start.toISOString()},${new Date(end.getTime() - 1000).toISOString()}`;
    const orders = [];

    for (let page = 1, lastPage = 1; page <= lastPage; page++) {
        const batch = await store.query('order', { ...ORDER_QUERY, scheduled_at, sort: '-created_at', limit: perPage, page });
        orders.push(...toRecords(batch));
        lastPage = Number(batch?.meta?.last_page) || 1;
    }

    return orders;
}

/** One page of the active orders that have no schedule yet, newest first, and how many there are in all. */
export async function loadUnscheduledOrders(store, { page = 1, perPage = UNSCHEDULED_PER_PAGE, query = '' } = {}) {
    const batch = await store.query('order', { ...ORDER_QUERY, scheduled_at_isNull: 1, sort: '-created_at', limit: perPage, page, ...(query ? { query } : {}) });
    const orders = toRecords(batch);

    return { orders, total: Number(batch?.meta?.total ?? orders.length) };
}

export default class OperationsSchedulerIndexRoute extends Route {
    @service store;
    @service abilities;
    @service hostRouter;

    beforeModel() {
        if (this.abilities.cannot('fleet-ops list order')) {
            return this.hostRouter.transitionTo('console.fleet-ops.index');
        }
    }

    async model() {
        // The board opens on today (company time) in day view. Only that day's jobs are loaded here; the controller
        // loads the range of any other day or week when it is shown.
        const controller = this.controllerFor('operations.scheduler.index');
        const { start, end } = controller.todayRange();
        const [scheduled, unscheduled, drivers] = await Promise.all([
            loadScheduledOrders(this.store, start, end),
            loadUnscheduledOrders(this.store),
            this.store.query('driver', {
                with: ['currentShift'],
                limit: 200,
            }),
        ]);

        return { scheduled, unscheduled, drivers, start, end };
    }

    setupController(controller, model) {
        super.setupController(controller, model);

        // Set drivers on the controller so the resource timeline can render them.
        // Orders are read reactively from the Ember Data store via computed getters.
        controller.set('drivers', model.drivers.toArray());
        controller.openOnToday(model);

        // Open SocketCluster subscriptions for real-time calendar updates.
        controller.subscribeToRealTimeUpdates();
    }

    resetController(controller) {
        // Close the board's own socket channels when the dispatcher navigates away
        // to prevent memory leaks and stale event handlers.
        controller.unsubscribeFromRealTimeUpdates();
    }
}
