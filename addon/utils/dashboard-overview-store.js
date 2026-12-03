import { tracked } from '@glimmer/tracking';

/**
 * Shared state of the overview dashboard (phase 3, part 3): the selected date range and the one
 * `fleet-ops/analytics/dashboard-overview` payload every overview widget reads from.
 *
 * A plain module singleton rather than a service: dashboard widgets render under the HOST owner
 * (console.home), where engine services are not registered, and all widgets on the page must see
 * the same range and the same data.
 */
export const RANGE_PRESETS = ['7d', '30d', '90d', 'this-month', 'last-month'];
export const DEFAULT_PRESET = '30d';

const pad = (n) => String(n).padStart(2, '0');
export const isoDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** [start, end] local Date objects (midnight) for a preset; `today` is injectable for tests. */
export function presetRange(preset, today = new Date()) {
    const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const daysBack = (n) => new Date(end.getFullYear(), end.getMonth(), end.getDate() - (n - 1));

    switch (preset) {
        case '7d':
            return [daysBack(7), end];
        case '90d':
            return [daysBack(90), end];
        case 'this-month':
            return [new Date(end.getFullYear(), end.getMonth(), 1), end];
        case 'last-month':
            return [new Date(end.getFullYear(), end.getMonth() - 1, 1), new Date(end.getFullYear(), end.getMonth(), 0)];
        case '30d':
        default:
            return [daysBack(30), end];
    }
}

export class DashboardOverviewStore {
    @tracked preset = DEFAULT_PRESET;
    /** Selected fleet uuid; null = all fleets. Filters every widget, the map included. */
    @tracked fleet = null;
    @tracked data = null;
    @tracked error = null;
    @tracked isLoading = false;
    /** Bumped on every new payload; charts key on it (with the locale) to rebuild. */
    @tracked version = 0;

    #request = null;
    #requestKey = null;

    get range() {
        return presetRange(this.preset);
    }

    get query() {
        const [start, end] = this.range;
        const query = { start: isoDay(start), end: isoDay(end) };
        if (this.fleet) query.fleet = this.fleet;
        return query;
    }

    /** Load once per range; widgets call this from their constructor, so concurrent calls share one request. */
    load(fetch, { force = false } = {}) {
        const query = this.query;
        const key = `${query.start}:${query.end}:${query.fleet ?? 'all'}`;

        if (!force && this.#requestKey === key && (this.#request || this.data)) {
            return this.#request ?? Promise.resolve(this.data);
        }

        this.#requestKey = key;
        this.isLoading = true;
        this.error = null;

        const request = fetch
            .get('fleet-ops/analytics/dashboard-overview', force ? { ...query, refresh: 1 } : query)
            .then((data) => {
                if (this.#request === request) {
                    this.data = data;
                    this.version += 1;
                }
                return data;
            })
            .catch((error) => {
                if (this.#request === request) {
                    this.error = error?.message ?? String(error);
                }
            })
            .finally(() => {
                if (this.#request === request) {
                    this.#request = null;
                    this.isLoading = false;
                }
            });

        this.#request = request;
        return request;
    }

    setPreset(fetch, preset) {
        this.preset = RANGE_PRESETS.includes(preset) ? preset : DEFAULT_PRESET;
        return this.load(fetch);
    }

    setFleet(fetch, fleet) {
        this.fleet = fleet || null;
        return this.load(fetch);
    }

    refresh(fetch) {
        return this.load(fetch, { force: true });
    }
}

const store = new DashboardOverviewStore();
export default store;
