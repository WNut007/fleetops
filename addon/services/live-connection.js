import Service, { inject as service } from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { debug } from '@ember/debug';

/** How often the socket is looked at while a live map is open. */
export const CHECK_INTERVAL_MS = 5000;
/** Not live for this long before the map says so (the token arrives a moment after the page opens). */
export const OFF_AFTER_MS = 15000;
/** While not live, the map reloads drivers and vehicles this often. */
export const FALLBACK_RELOAD_MS = 60000;

/**
 * Whether the console's socket is delivering events: connected, with at least one channel the server
 * accepted. The console always listens to its user and company channels, so a live console has some.
 * A connection without a token in `enforce` mode is open but every channel is refused, so it counts as
 * not live; with socket auth turned off the anonymous channels are accepted, so it counts as live.
 *
 * @param {Object|null} client SocketCluster client
 * @return {Boolean}
 */
export function socketIsLive(client) {
    if (!client || client.state !== 'open' || typeof client.subscriptions !== 'function') {
        return false;
    }

    return client.subscriptions(false).length > 0;
}

/**
 * LiveConnectionService
 *
 * Tells the live map when the socket stops delivering positions (no token, server down, refused
 * channels), so it can say so and reload drivers and vehicles itself instead of showing markers that
 * silently stand still (docs/socket-findings.md, "silent failure").
 *
 * A map calls `watch(callback)` and gets back an unwatch function. The callback receives:
 *   - 'off'    once the socket has not been live for OFF_AFTER_MS
 *   - 'reload' every FALLBACK_RELOAD_MS while it stays off
 *   - 'live'   when it is live again (the map catches up once)
 * The check runs on a native timer only while some map watches, never on the run loop (it would keep
 * test waiters open).
 */
export default class LiveConnectionService extends Service {
    @service socket;

    /** True while the socket has not been live for OFF_AFTER_MS. */
    @tracked isOff = false;

    watchers = new Set();
    timer = null;
    notLiveSince = null;
    lastReloadAt = null;

    /** Clock, replaceable in tests. */
    now() {
        return Date.now();
    }

    watch(callback) {
        this.watchers.add(callback);
        this.start();

        return () => this.unwatch(callback);
    }

    unwatch(callback) {
        this.watchers.delete(callback);
        if (this.watchers.size === 0) {
            this.stop();
        }
    }

    start() {
        if (this.timer) {
            return;
        }

        this.notLiveSince = null;
        this.timer = setInterval(() => this.check(), CHECK_INTERVAL_MS);
        this.check();
    }

    stop() {
        clearInterval(this.timer);
        this.timer = null;
        this.notLiveSince = null;
        this.lastReloadAt = null;
        this.isOff = false;
    }

    client() {
        try {
            return this.socket.instance();
        } catch {
            return null;
        }
    }

    check() {
        const now = this.now();

        if (socketIsLive(this.client())) {
            this.notLiveSince = null;
            if (this.isOff) {
                this.isOff = false;
                this.lastReloadAt = null;
                this.notify('live');
            }
            return;
        }

        if (this.notLiveSince === null) {
            this.notLiveSince = now;
        }

        if (!this.isOff) {
            if (now - this.notLiveSince >= OFF_AFTER_MS) {
                this.isOff = true;
                this.lastReloadAt = now;
                this.notify('off');
            }
            return;
        }

        if (now - this.lastReloadAt >= FALLBACK_RELOAD_MS) {
            this.lastReloadAt = now;
            this.notify('reload');
        }
    }

    notify(reason) {
        for (const callback of [...this.watchers]) {
            try {
                callback(reason);
            } catch (error) {
                debug(`[live-connection] watcher failed on ${reason}: ${error.message}`);
            }
        }
    }

    willDestroy() {
        super.willDestroy(...arguments);
        this.watchers.clear();
        this.stop();
    }
}
