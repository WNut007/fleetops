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

    /**
     * The company's fleets for the picker. Each row shows its vehicle and driver counts; a name that occurs more than
     * once also shows the fleet's first plate, which is what tells such fleets apart.
     */
    get fleets() {
        const list = this.store.data?.fleets ?? [];
        const seen = new Map();
        for (const fleet of list) seen.set(fleet.name, (seen.get(fleet.name) ?? 0) + 1);
        return list.map((fleet) => {
            const plate = seen.get(fleet.name) > 1 ? fleet.plate : null;
            const counts = [this.intl.t('widget.overview.fleet.vehicles', { count: fleet.vehicles ?? 0 }), this.intl.t('widget.overview.fleet.drivers', { count: fleet.drivers ?? 0 })];
            return { ...fleet, label: plate ? `${fleet.name} · ${plate}` : fleet.name, meta: [plate, ...counts].filter(Boolean).join(' · ') };
        });
    }

    /** Label of the selected fleet, or null for "all fleets". */
    get fleetName() {
        if (!this.store.fleet) return null;
        return this.fleets.find((f) => f.id === this.store.fleet)?.label ?? this.store.data?.fleet?.name ?? null;
    }

    /** Fleets whose name or plate contains every word typed in the picker search. */
    get matchingFleets() {
        if (!this.fleetQuery.trim()) return this.fleets;
        return this.fleets.filter((f) => matches(this.fleetQuery, f.name, f.plate));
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
