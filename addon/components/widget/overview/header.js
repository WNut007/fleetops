import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import WidgetOverviewBaseComponent from './base';
import { RANGE_PRESETS } from '../../../utils/dashboard-overview-store';
import { matches } from './map';

/** Picker rows shown at once; the search box narrows longer lists. */
const MAX_FLEETS = 50;

/** Title, subtitle, fleet picker, date-range picker and refresh for the overview dashboard. */
export default class WidgetOverviewHeaderComponent extends WidgetOverviewBaseComponent {
    static widgetId = 'fleet-ops-overview-header-widget';

    presets = RANGE_PRESETS;

    @tracked fleetQuery = '';

    get rangeLabel() {
        const [start, end] = this.store.range;
        const fmt = (date, withYear) =>
            new Intl.DateTimeFormat(this.locale, withYear ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' }).format(date);
        return `${fmt(start, start.getFullYear() !== end.getFullYear())} – ${fmt(end, true)}`;
    }

    get fleets() {
        return this.store.data?.fleets ?? [];
    }

    /** Name of the selected fleet, or null for "all fleets". */
    get fleetName() {
        if (!this.store.fleet) return null;
        return this.store.data?.fleet?.name ?? this.fleets.find((f) => f.id === this.store.fleet)?.name ?? null;
    }

    /** Fleets whose name contains every word typed in the picker search. */
    get matchingFleets() {
        if (!this.fleetQuery.trim()) return this.fleets;
        return this.fleets.filter((f) => matches(this.fleetQuery, f.name));
    }

    get visibleFleets() {
        return this.matchingFleets.slice(0, MAX_FLEETS);
    }

    get hiddenFleets() {
        return Math.max(this.matchingFleets.length - MAX_FLEETS, 0);
    }

    @action selectPreset(preset, dd) {
        this.store.setPreset(this.fetch, preset);
        dd?.actions?.close?.();
    }

    @action selectFleet(id, dd) {
        this.store.setFleet(this.fetch, id);
        this.fleetQuery = '';
        dd?.actions?.close?.();
    }

    @action onFleetQuery(event) {
        this.fleetQuery = event.target.value;
    }
}
