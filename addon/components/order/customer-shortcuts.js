import Component from '@glimmer/component';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { savedPlaces, repeatPlan, stopsOf } from '../../utils/order-history';

/**
 * Order entry §2 (orderinput.png): once a customer is picked, their last order ("ทำซ้ำ") and the places they use,
 * most used first. Reads the customer's recent orders only (read-only); nothing is saved here.
 *
 * @order the order being entered; @onFilled(section) after places or a repeat filled the form.
 */
export default class OrderCustomerShortcutsComponent extends Component {
    @service store;
    @service intl;
    @service notifications;
    @service modalsManager;
    @service orderCreation;
    @service customerOrderHistory;

    get orders() {
        return this.customerOrderHistory.customerId === this.customerId ? this.customerOrderHistory.orders : [];
    }

    get isLoading() {
        return this.customerOrderHistory.isLoading;
    }

    get customer() {
        return this.args.order?.customer ?? null;
    }

    get customerId() {
        return this.customer?.id ?? this.customer?.uuid ?? null;
    }

    get lastOrder() {
        return this.orders[0] ?? null;
    }

    get lastStops() {
        return stopsOf(this.lastOrder);
    }

    get places() {
        return savedPlaces(this.orders);
    }

    get visible() {
        return Boolean(this.customerId);
    }

    get payload() {
        return this.args.order?.payload;
    }

    get hasRouteOrItems() {
        const payload = this.payload;
        if (!payload) return false;
        return Boolean(payload.pickup || payload.dropoff || payload.waypoints?.length || payload.entities?.length);
    }

    @action load() {
        this.customerOrderHistory.load.perform(this.customerId);
    }

    /** a saved place as the pickup (or the first stop) */
    @action usePickup(place) {
        const payload = this.payload;
        if (!payload) return;
        if (payload.waypoints?.length) {
            const first = payload.waypoints.objectAt ? payload.waypoints.objectAt(0) : payload.waypoints[0];
            if (first) first.set('place', place);
        } else {
            payload.set('pickup', place);
        }
        this.#changed('route.pickup.changed');
        this.args.onFilled?.('route');
    }

    /** a saved place as a drop-off: the drop-off when empty, otherwise one more stop */
    @action useDropoff(place) {
        const payload = this.payload;
        if (!payload) return;
        if (payload.waypoints?.length) {
            this.#addWaypoint(place);
        } else if (!payload.dropoff || !payload.pickup) {
            payload.set(payload.pickup ? 'dropoff' : 'pickup', place);
        } else {
            // pickup + drop-off already set: switch to stops so nothing is overwritten
            const { pickup, dropoff } = payload;
            payload.setProperties({ pickup: null, dropoff: null });
            [pickup, dropoff, place].forEach((stop) => this.#addWaypoint(stop));
        }
        this.#changed('route.dropoff.changed');
        this.args.onFilled?.('route');
    }

    @action repeatLast() {
        const order = this.lastOrder;
        if (!order) return;
        if (!this.hasRouteOrItems) return this.#repeat(order);
        return this.modalsManager.confirm({
            title: this.intl.t('order-entry.customer.repeat-confirm-title'),
            body: this.intl.t('order-entry.customer.repeat-confirm-body'),
            acceptButtonText: this.intl.t('order-entry.customer.repeat'),
            confirm: (modal) => {
                modal.done();
                this.#repeat(order);
            },
        });
    }

    #repeat(order) {
        const plan = repeatPlan(order);
        const target = this.args.order;
        const payload = target.payload;
        payload.waypoints?.clear?.();
        payload.entities?.clear?.();
        if (plan.multi) {
            payload.setProperties({ pickup: null, dropoff: null });
            plan.stops.forEach((place) => this.#addWaypoint(place));
        } else {
            payload.setProperties({ pickup: plan.pickup, dropoff: plan.dropoff });
        }
        for (const attrs of plan.entities) payload.entities.pushObject(this.store.createRecord('entity', attrs));
        if (plan.notes && !target.notes) target.set('notes', plan.notes);
        this.#changed('order.repeated');

        const sameType = !plan.orderConfigId || plan.orderConfigId === target.order_config_uuid;
        this.notifications.info(
            sameType
                ? this.intl.t('order-entry.customer.repeated', { tracking: order.tracking ?? order.public_id })
                : this.intl.t('order-entry.customer.repeated-other-type', { tracking: order.tracking ?? order.public_id, type: plan.orderConfigName })
        );
        this.args.onFilled?.(sameType ? 'items' : 'customer');
    }

    #addWaypoint(place) {
        const customer = this.customer?.constructor?.modelName ? this.customer : undefined;
        const waypoint = this.store.createRecord('waypoint', { place, type: 'dropoff', customer });
        this.payload.waypoints.pushObject(waypoint);
    }

    #changed(reason) {
        this.orderCreation?.requestServiceQuoteRefresh?.(reason, this.args.order);
    }
}
