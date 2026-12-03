import WidgetOverviewBaseComponent from './base';

/** The six KPI tiles across the top of the overview dashboard. */
export default class WidgetOverviewKpisComponent extends WidgetOverviewBaseComponent {
    static widgetId = 'fleet-ops-overview-kpis-widget';

    get kpis() {
        return this.data?.kpis ?? {};
    }

    get tiles() {
        const k = this.kpis;
        const pct = (rate) => (typeof rate === 'number' ? `(${this.formatNumber(rate, 1)}%)` : null);

        return [
            {
                key: 'orders',
                icon: 'box-open',
                value: this.formatNumber(k.orders?.value),
                delta: this.delta(k.orders?.value, k.orders?.previous),
            },
            { key: 'on-time', icon: 'circle-check', empty: !k.on_time },
            {
                key: 'exceptions',
                icon: 'triangle-exclamation',
                value: this.formatNumber(k.exceptions?.value),
                extra: pct(k.exceptions?.rate),
                delta: this.delta(k.exceptions?.value, k.exceptions?.previous, { higherIsBetter: false }),
                isNew: k.exceptions?.value > 0 && !k.exceptions?.previous,
            },
            { key: 'delay-risk', icon: 'clock', empty: !k.delay_risk },
            {
                key: 'transit',
                icon: 'gauge-high',
                value: this.formatNumber(k.transit_days?.value, 1),
                unit: 'days',
                delta: this.delta(k.transit_days?.value, k.transit_days?.previous, { higherIsBetter: false }),
                empty: k.transit_days?.value === null || k.transit_days?.value === undefined,
            },
            {
                key: 'drivers-online',
                icon: 'steering-wheel',
                value: this.formatNumber(k.drivers_online?.value),
                extra: k.drivers_online ? `/ ${this.formatNumber(k.drivers_online.total)}` : null,
                live: true,
            },
        ];
    }
}
