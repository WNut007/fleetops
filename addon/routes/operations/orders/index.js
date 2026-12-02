import Route from '@ember/routing/route';
import { inject as service } from '@ember/service';

export default class OperationsOrdersIndexRoute extends Route {
    @service store;
    @service liveMapPrefetch;

    queryParams = {
        page: { refreshModel: true },
        limit: { refreshModel: true },
        sort: { refreshModel: true },
        query: { refreshModel: true },
        status: { refreshModel: true },
        public_id: { refreshModel: true },
        internal_id: { refreshModel: true },
        payload: { refreshModel: true },
        tracking: { refreshModel: true },
        facilitator: { refreshModel: true },
        driver: { refreshModel: true },
        vehicle: { refreshModel: true },
        customer: { refreshModel: true },
        pickup: { refreshModel: true },
        dropoff: { refreshModel: true },
        created_at: { refreshModel: true },
        updated_at: { refreshModel: true },
        scheduled_at: { refreshModel: true },
        without_driver: { refreshModel: true },
        bulk_query: { refreshModel: true },
        after: { refreshModel: true },
        before: { refreshModel: true },
        type: { refreshModel: true },
        layout: { refreshModel: false },
        // the live map order panel's filter pill: the panel reloads its own list
        orderFilter: { refreshModel: false, replace: true },
    };

    /**
     * The map layout does not wait for the orders table page: the live map's own requests start here
     * instead (before the page renders), and the controller loads the page when the table or board is
     * shown, or before the idle table pre-render.
     */
    model(params) {
        if ((params.layout ?? 'map') === 'map') {
            this.liveMapPrefetch.start();
            return { deferredOrderQuery: { ...params } };
        }
        return this.store.query('order', params);
    }

    setupController(controller, model) {
        super.setupController(...arguments);
        controller.useOrders?.(model);
    }

    resetController(controller, isExiting) {
        super.resetController(...arguments);
        if (isExiting) controller.resetKeepAlive?.();
    }
}
