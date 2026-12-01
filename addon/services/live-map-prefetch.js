import Service, { inject as service } from '@ember/service';

/** A prefetched response not picked up within this time is dropped and fetched again by its consumer. */
const TTL_MS = 30000;

/**
 * Starts the live map's requests from the orders route, before the page renders.
 *
 * The live map, the order panel, the operations monitor and the map toolbar each fetched their
 * data from their constructors or insert hooks, i.e. only after the whole Fleet-Ops page had
 * rendered (a 0.5-1 s task). The requests that do not depend on the rendered map (no viewport
 * bounds) are started here instead; each consumer takes its response with `take()` using the
 * exact same arguments it would pass to `fetch.get`, and falls back to fetching when nothing was
 * prefetched. Viewport-filtered drivers / vehicles / places still need the map's bounds.
 */
export default class LiveMapPrefetchService extends Service {
    @service fetch;
    @service abilities;
    @service mapSettings;
    @service orderListOverlay;

    #entries = new Map();

    static key(url, params = {}, options = {}) {
        return `${url}|${JSON.stringify(params)}|${JSON.stringify(options)}`;
    }

    /** Kick off everything the live map page needs that does not depend on the rendered map. */
    start() {
        this.#prune();
        this.get('fleet-ops/live/operations-monitor', {}, { namespace: 'int/v1' });
        this.get('fleet-ops/metrics', { discover: ['active_live_orders'] });
        if (this.abilities.can('fleet-ops list route')) {
            this.get('fleet-ops/live/routes', {}, { normalizeToEmberData: true, normalizeModelType: 'route' });
        }
        if (this.mapSettings.fitMapToVehicles && this.abilities.can('fleet-ops list vehicle')) {
            this.get('fleet-ops/live/vehicles', { limit: 500 });
        }
        this.orderListOverlay.prefetch();
    }

    /** Start one request (or reuse the one already in flight for the same arguments). */
    get(url, params = {}, options = {}) {
        const key = LiveMapPrefetchService.key(url, params, options);
        const existing = this.#entries.get(key);
        if (existing && Date.now() - existing.at < TTL_MS) return existing.promise;

        const promise = this.fetch.get(url, params, options);
        // The consumer handles a failure; this only keeps an unclaimed rejection from being reported.
        promise.catch(() => {});
        this.#entries.set(key, { promise, at: Date.now() });
        return promise;
    }

    /** The prefetched response for these arguments, once; null when there is none (fetch it then). */
    take(url, params = {}, options = {}) {
        const key = LiveMapPrefetchService.key(url, params, options);
        const entry = this.#entries.get(key);
        if (!entry) return null;
        this.#entries.delete(key);
        return Date.now() - entry.at < TTL_MS ? entry.promise : null;
    }

    #prune() {
        const now = Date.now();
        for (const [key, entry] of this.#entries) {
            if (now - entry.at >= TTL_MS) this.#entries.delete(key);
        }
    }
}
