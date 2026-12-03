import WidgetOverviewBaseComponent from './base';

const ICONS = { dispatched: 'paper-plane', started: 'box-open', in_transit: 'truck', completed: 'check' };

/** Where the orders of the range are now: dispatched → picked up → in transit → delivered. */
export default class WidgetOverviewPipelineComponent extends WidgetOverviewBaseComponent {
    static widgetId = 'fleet-ops-overview-pipeline-widget';

    get steps() {
        return (this.data?.pipeline ?? []).map((step) => ({
            ...step,
            icon: ICONS[step.key] ?? 'circle',
            labelKey: `widget.overview.pipeline.${step.key.replace('_', '-')}`,
            countText: this.formatNumber(step.count),
            shareText: typeof step.share === 'number' ? `${this.formatNumber(step.share, 1)}%` : '–',
        }));
    }

    get isEmpty() {
        return !this.steps.some((step) => step.count > 0);
    }
}
