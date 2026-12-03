import { action } from '@ember/object';
import WidgetOverviewBaseComponent from './base';
import { RANGE_PRESETS } from '../../../utils/dashboard-overview-store';

/** Title, subtitle, date-range picker and refresh for the overview dashboard. */
export default class WidgetOverviewHeaderComponent extends WidgetOverviewBaseComponent {
    static widgetId = 'fleet-ops-overview-header-widget';

    presets = RANGE_PRESETS;

    get rangeLabel() {
        const [start, end] = this.store.range;
        const fmt = (date, withYear) =>
            new Intl.DateTimeFormat(this.locale, withYear ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' }).format(date);
        return `${fmt(start, start.getFullYear() !== end.getFullYear())} – ${fmt(end, true)}`;
    }

    @action selectPreset(preset, dd) {
        this.store.setPreset(this.fetch, preset);
        dd?.actions?.close?.();
    }
}
