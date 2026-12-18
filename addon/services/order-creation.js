import Service, { inject as service } from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { set } from '@ember/object';
import { next } from '@ember/runloop';
import Evented from '@ember/object/evented';
import { serializeInstallations } from '../utils/order-installations';

export const SERVICE_QUOTE_REFRESH_REQUESTED = 'service-quote-refresh-requested';

export default class OrderCreationService extends Service.extend(Evented) {
    @service orderActions;
    @tracked context;
    @tracked order;
    @tracked cfManager;
    @tracked serviceQuoteOverrides = {};
    /** round 2 J: the order being moved between ฟอร์มด่วน and ฟอร์มเต็ม (everything entered goes with it) */
    carried = null;

    carry(order) {
        this.carried = order ?? null;
    }

    takeCarried() {
        const order = this.carried;
        this.carried = null;
        return order;
    }
    orderValidationRules = {};

    newOrder(attrs = {}) {
        const order = this.orderActions.createNewInstance(attrs);
        this.order = order;

        next(() => {
            this.addContext('order', order);
        });

        return order;
    }

    getContext(key) {
        return key ? this.context[key] : this.context;
    }

    addContext(key, value) {
        this.context = {
            ...this.context,
            [key]: value,
        };
        this[key] = value;
    }

    removeContext(key) {
        delete this.context[key];
    }

    /** Save a new order with the installation jobs entered at its stops (sent once, with the order). */
    async save(order) {
        set(order, 'installations', serializeInstallations(order));
        try {
            return await order.save();
        } finally {
            set(order, 'installations', null);
        }
    }

    requestServiceQuoteRefresh(reason, order = this.order) {
        this.trigger(SERVICE_QUOTE_REFRESH_REQUESTED, {
            reason,
            order,
        });
    }

    setServiceQuoteOverride(key, config = {}) {
        this.serviceQuoteOverrides = {
            ...this.serviceQuoteOverrides,
            [key]: {
                ...config,
                key,
            },
        };
    }

    getServiceQuoteOverride() {
        return Object.values(this.serviceQuoteOverrides ?? {}).find((override) => override?.mode === 'locked') ?? null;
    }

    clearServiceQuoteOverride(key) {
        const overrides = { ...(this.serviceQuoteOverrides ?? {}) };
        delete overrides[key];
        this.serviceQuoteOverrides = overrides;
    }

    setOrderValidationRule(key, fn) {
        if (typeof fn !== 'function') {
            return;
        }

        this.orderValidationRules = {
            ...(this.orderValidationRules ?? {}),
            [key]: fn,
        };
    }

    clearOrderValidationRule(key) {
        const rules = { ...(this.orderValidationRules ?? {}) };
        delete rules[key];
        this.orderValidationRules = rules;
    }

    validateOrderRules(order, cfManager = null) {
        return Object.values(this.orderValidationRules ?? {}).every((fn) => fn(order, cfManager) !== false);
    }
}
