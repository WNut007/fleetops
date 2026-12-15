import Component from '@glimmer/component';

/** The customers of an order's stops, each listed once; the order's own customer when no stop has one. */
export default class OrderCustomerAvatarStackComponent extends Component {
    get entries() {
        const customers = new Map();

        // Only stops that have a customer: stops without one used to render as blank avatars.
        (this.args.waypoints ?? []).forEach((waypoint, index) => {
            const customer = waypoint?.customer;
            if (!customer) return;

            const key = customer.public_id ?? customer.id ?? `wp-${index}`;
            if (!customers.has(key)) customers.set(key, { key, name: customer.name, photoUrl: customer.photo_url });
        });

        const fallback = this.args.fallbackCustomer;
        if (customers.size === 0 && fallback?.name) {
            return [{ key: fallback.public_id ?? fallback.id ?? 'order-customer', name: fallback.name, photoUrl: fallback.photo_url }];
        }

        return [...customers.values()];
    }
}
