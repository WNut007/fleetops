import Service, { inject as service } from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { task } from 'ember-concurrency';

export const HISTORY_SIZE = 20;

/**
 * The picked customer's recent orders for the order entry page (saved places, repeat, item suggestions).
 * One read-only query per customer, shared by the components on the page.
 */
export default class CustomerOrderHistoryService extends Service {
    @service store;
    @tracked customerId = null;
    @tracked orders = [];

    get isLoading() {
        return this.load.isRunning;
    }

    /** Load (once per customer); a different customer replaces the list. */
    @task({ restartable: true }) *load(customerId) {
        if (customerId === this.customerId && (this.orders.length || !customerId)) return this.orders;
        this.customerId = customerId;
        this.orders = [];
        if (!customerId) return this.orders;
        try {
            const orders = yield this.store.query('order', { customer: customerId, limit: HISTORY_SIZE, sort: '-created_at' });
            this.orders = (orders?.toArray?.() ?? [...(orders ?? [])]).filter((order) => !order.isNew);
        } catch {
            // a convenience only: the page works without history
            this.orders = [];
        }
        return this.orders;
    }

    reset() {
        this.load.cancelAll();
        this.customerId = null;
        this.orders = [];
    }
}
