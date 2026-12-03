import WidgetOverviewBaseComponent from './base';

/** Lanes (pickup → drop-off) by late share. Empty until promised delivery times are recorded. */
export default class WidgetOverviewRoutesAtRiskComponent extends WidgetOverviewBaseComponent {
    static widgetId = 'fleet-ops-overview-routes-at-risk-widget';

    get routes() {
        return this.data?.routes_at_risk ?? null;
    }
}
