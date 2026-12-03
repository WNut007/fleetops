import WidgetOverviewBaseComponent from './base';

/**
 * Delay-risk analysis. Needs a promised delivery time per order (docs/dashboard-data-plan.md, step 2),
 * which the system does not record yet, so it shows its empty state until the API returns data.
 */
export default class WidgetOverviewDelayRiskComponent extends WidgetOverviewBaseComponent {
    static widgetId = 'fleet-ops-overview-delay-risk-widget';

    get risk() {
        return this.data?.delay_risk ?? null;
    }
}
