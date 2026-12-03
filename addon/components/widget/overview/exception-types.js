import WidgetOverviewBaseComponent from './base';

const TYPE_ICONS = {
    vehicle: 'truck',
    driver: 'id-card',
    route: 'route',
    'payload-cargo': 'box-open',
    'software-technical': 'microchip',
    operational: 'gear',
    customer: 'user',
    security: 'shield-halved',
    'environmental-sustainability': 'leaf',
    inspection: 'clipboard-check',
};

export const typeKey = (type) =>
    String(type || 'other')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');

/** Exceptions (Issues module) by type in the range, with the change against the previous period. */
export default class WidgetOverviewExceptionTypesComponent extends WidgetOverviewBaseComponent {
    static widgetId = 'fleet-ops-overview-exception-types-widget';

    typeLabel(type) {
        const key = `widget.overview.issue-type.${typeKey(type)}`;
        return this.intl.exists(key) ? this.intl.t(key) : String(type).replace(/[_-]+/g, ' ');
    }

    get rows() {
        return (this.data?.exception_types ?? []).map((row) => ({
            ...row,
            label: this.typeLabel(row.type),
            icon: TYPE_ICONS[typeKey(row.type)] ?? 'circle-exclamation',
            countText: this.formatNumber(row.count),
            delta: this.delta(row.count, row.previous, { higherIsBetter: false }),
        }));
    }

    get total() {
        const kpi = this.data?.kpis?.exceptions;
        return kpi ? { countText: this.formatNumber(kpi.value), delta: this.delta(kpi.value, kpi.previous, { higherIsBetter: false }) } : null;
    }
}
