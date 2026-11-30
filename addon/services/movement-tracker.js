/**
 * MovementTrackerService
 *
 * Handles real-time marker movement via SocketCluster events.
 * Refactored to use the provider-agnostic MapManagerService instead of
 * accessing Leaflet marker objects directly.
 *
 * The EventBuffer is preserved, but marker manipulation now goes through
 * `mapManager.updateMarkerPosition()` and `mapManager.setMarkerRotation()`
 * so it works with any map provider.
 *
 * Backward-compatible: the `model.leafletLayer` path is still tried as
 * a last resort so that existing code continues to work during migration.
 */
import Service from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { getOwner } from '@ember/application';
import { task, timeout } from 'ember-concurrency';
import { debug } from '@ember/debug';
import { registerDestructor } from '@ember/destroyable';
import telemetryTimestamp from '../utils/telemetry-timestamp';
import getModelName from '@fleetbase/ember-core/utils/get-model-name';
import LeafletTrackingMarkerComponent from '../components/leaflet-tracking-marker';

/**
 * The server stamps socket events with a UTC time and no zone ("2026-11-21 04:44:12"). The
 * browser parses that as local time, which put "last seen" hours off (7 in Bangkok). Read such
 * a stamp as UTC; anything with a zone or offset passes through unchanged.
 */
export function serverTime(value) {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value)) {
        return `${value.replace(' ', 'T')}Z`;
    }

    return value;
}

export class EventBuffer {
    @tracked events = [];
    @tracked waitTime = 1000 * 3;
    @tracked callback;
    @tracked intervalId;
    @tracked model;

    /** @type {import('./map-manager').default|null} */
    mapManager = null;
    latestPositionAt = null;
    latestSentAt = null;
    /** Held while the map showing this marker is hidden: no timer, no animation, newest event kept. */
    paused = false;

    constructor(model, { callback = null, waitTime = 1000 * 3, mapManager = null }) {
        this.model = model;
        this.callback = callback;
        this.waitTime = waitTime;
        this.mapManager = mapManager;
        const initialPosition = telemetryTimestamp(model?.telematics?.last_event_at);
        this.latestPositionAt = Number.isFinite(initialPosition) ? initialPosition : null;
    }

    /** Whether an event sent at `createdAt` is newer than every one applied so far. */
    #isNewer(createdAt) {
        const sentAt = new Date(serverTime(createdAt)).getTime();
        if (!Number.isFinite(sentAt) || (this.latestSentAt !== null && sentAt < this.latestSentAt)) {
            return false;
        }
        this.latestSentAt = sentAt;
        return true;
    }

    /**
     * Resolve the marker id for the tracked model.
     * @returns {string|null}
     */
    #getMarkerId() {
        return this.model?.id ?? null;
    }

    /**
     * Calculate distance in metres between two positions.
     * Uses the adapter when available, falls back to Haversine.
     *
     * @param {{ lat: number, lng: number }} prev
     * @param {number[]} nextLatLng - [lat, lng]
     * @returns {number}
     */
    #calcDistance(prev, nextLatLng) {
        if (this.mapManager) {
            return this.mapManager.distanceBetween(prev.lat, prev.lng, nextLatLng[0], nextLatLng[1]);
        }
        const R = 6371000;
        const dLat = ((nextLatLng[0] - prev.lat) * Math.PI) / 180;
        const dLng = ((nextLatLng[1] - prev.lng) * Math.PI) / 180;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos((prev.lat * Math.PI) / 180) * Math.cos((nextLatLng[0] * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    start() {
        this.intervalId = setInterval(() => {
            const bufferReady = this.process.isIdle && this.events.length > 0;
            if (bufferReady) {
                this.process.perform();
            }
        }, this.waitTime);
    }

    stop() {
        clearInterval(this.intervalId);
    }

    clear() {
        this.events = [];
    }

    add(event) {
        // While paused only the newest position matters: on resume the marker jumps straight to it.
        this.events = this.paused ? [event] : [...this.events, event];
    }

    pause() {
        if (this.paused) return;
        this.paused = true;
        this.stop();
    }

    /** Apply the newest held position at once (no slide), then go back to buffered processing. */
    resume() {
        if (!this.paused) return;
        this.paused = false;
        if (this.events.length > 0 && this.process.isIdle) {
            this.process.perform({ instant: true });
        }
        this.start();
    }

    removeByIndex(index) {
        this.events = this.events.filter((_, i) => i !== index);
    }

    remove(event) {
        this.events = this.events.filter((e) => e !== event);
    }

    @task *process(options = {}) {
        debug('Processing movement tracker event buffer.');
        const instant = options?.instant === true;

        const eventsToProcess = [...this.events];
        this.events = [];

        eventsToProcess.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
        debug(`[MovementTracker EventBuffer processing ${eventsToProcess.length} events]`);

        for (const output of eventsToProcess) {
            const { event, data } = output;
            if (data?.additionalData?.position_at) {
                const observedAt = telemetryTimestamp(data.additionalData.position_at);
                if (!Number.isFinite(observedAt) || (this.latestPositionAt !== null && observedAt < this.latestPositionAt)) continue;
                this.latestPositionAt = observedAt;
                this.model?.setProperties?.({ location: data.location, speed: data.speed, heading: data.heading });
            } else if (data?.location && this.#isNewer(output.created_at)) {
                // A location pushed by the driver app (/drivers/{id}/track) carries no telematics
                // timestamp. Without this only the marker moved: tables showed the old location and
                // "last seen" until the page was reloaded.
                const sentAt = new Date(serverTime(output.created_at));
                this.model?.setProperties?.({ location: data.location, speed: data.speed, heading: data.heading, updated_at: sentAt });
            }

            // Resolve marker via adapter (provider-agnostic) or Leaflet fallback
            const markerId = this.#getMarkerId();
            const hasAdapterMarker = markerId && this.mapManager?.hasMarker(markerId);
            const leafletMarker = !hasAdapterMarker ? this.model?.leafletLayer || this.model?._layer || this.model?._marker : null;

            if (!hasAdapterMarker && (!leafletMarker || !leafletMarker._map)) {
                debug('No marker or marker not on map yet');
                continue;
            }

            debug(`${event} - ${data.id} ${data.additionalData?.index ? '#' + data.additionalData?.index : ''} (${output.created_at}) [ ${data.location.coordinates.join(' ')} ]`);

            // GeoJSON -> [lat, lng]
            const [lng, lat] = data.location.coordinates;
            const nextLatLng = [lat, lng];

            // Calculate distance for animation duration
            let meters = 0;
            if (hasAdapterMarker) {
                const adapterCenter = this.mapManager.getCenter?.();
                if (adapterCenter) meters = this.#calcDistance(adapterCenter, nextLatLng);
            } else if (leafletMarker) {
                const map = leafletMarker._map;
                const prev = leafletMarker.getLatLng();
                meters = map ? map.distance(prev, nextLatLng) : prev.distanceTo(nextLatLng);
            }

            let mps = Number.isFinite(data.speed) && data.speed > 0 ? data.speed : null;
            const durationMs = mps ? Math.max(100, Math.min((meters / mps) * 1000, 500)) : 500;

            try {
                if (hasAdapterMarker) {
                    // ── Provider-agnostic path ─────────────────────────────
                    if (Number.isFinite(data.heading) && data.heading !== -1) {
                        this.mapManager.setMarkerRotation(markerId, data.heading);
                    }
                    this.mapManager.updateMarkerPosition(markerId, lat, lng, !instant, instant ? 0 : durationMs);
                } else if (leafletMarker) {
                    // ── Leaflet backward-compat path ───────────────────────
                    if (typeof leafletMarker.setRotationAngle === 'function' && Number.isFinite(data.heading) && data.heading !== -1) {
                        leafletMarker.setRotationAngle(data.heading);
                    }
                    if (!instant && typeof leafletMarker.slideTo === 'function') {
                        leafletMarker.slideTo(nextLatLng, { duration: durationMs });
                    } else {
                        leafletMarker.setLatLng(nextLatLng);
                    }
                }

                if (typeof this.callback === 'function') {
                    this.callback(output, { nextLatLng, duration: durationMs, mps });
                }

                if (!instant) yield timeout(durationMs + 50);
            } catch (err) {
                debug('MovementTracker EventBuffer error: ' + err.message);
            }
        }

        debug(`[MovementTracker EventBuffer finished processing ${eventsToProcess.length} events]`);
    }
}

export default class MovementTrackerService extends Service {
    @service socket;
    @service universe;
    @service mapManager;

    @tracked channels = [];
    @tracked buffers = new Map();
    reconnectConsumer;
    /** Channel ids already being listened to: each live map visit calls track() again per marker. */
    #trackedChannelIds = new Set();
    /** Channel ids whose buffers are held (their map is hidden). */
    #pausedChannelIds = new Set();

    constructor() {
        super(...arguments);
        this.registerTrackingMarker();
        registerDestructor(this, () => {
            this.reconnectConsumer?.close();
            this.buffers.forEach((buffer) => buffer.stop());
        });
    }

    #getOwner(owner = null) {
        return owner ?? this.universe.getApplicationInstance() ?? getOwner(this);
    }

    #getBuffer(key, model, opts = {}) {
        let buf = this.buffers.get(key);
        if (!buf) {
            buf = new EventBuffer(model, { ...opts, mapManager: this.mapManager });
            buf.start();
            if (this.#pausedChannelIds.has(key)) buf.pause();
            this.buffers.set(key, buf);
        }
        return buf;
    }

    #channelIdFor(model) {
        return `${getModelName(model)}.${model.id}`;
    }

    /**
     * Hold position updates for these models while the map showing them is hidden: no buffer
     * timers and no marker animation. Socket channels stay open, so nothing is missed.
     */
    pause(models = []) {
        for (const model of models) {
            if (!model?.id) continue;
            const channelId = this.#channelIdFor(model);
            this.#pausedChannelIds.add(channelId);
            this.buffers.get(channelId)?.pause();
        }
    }

    /** Release held updates: each marker jumps to its newest position. */
    resume(models = []) {
        for (const model of models) {
            if (!model?.id) continue;
            const channelId = this.#channelIdFor(model);
            this.#pausedChannelIds.delete(channelId);
            this.buffers.get(channelId)?.resume();
        }
    }

    registerTrackingMarker(_owner = null) {
        const owner = this.#getOwner(_owner);
        const emberLeafletService = owner.lookup('service:ember-leaflet');

        if (emberLeafletService) {
            const alreadyRegistered = emberLeafletService.components.find((registeredComponent) => registeredComponent.name === 'leaflet-tracking-marker');
            if (alreadyRegistered) return;

            // we then invoke the `registerComponent` method
            emberLeafletService.registerComponent('leaflet-tracking-marker', {
                as: 'tracking-marker',
                component: LeafletTrackingMarkerComponent,
            });
        }
    }

    closeChannels() {
        this.watchReconnect.cancelAll();
        this.reconnectConsumer?.close();
        this.buffers.forEach((buffer) => buffer.stop());
        this.buffers.clear();
        this.channels.forEach((channel) => {
            channel.close();
        });
        this.channels = [];
        this.#trackedChannelIds.clear();
        this.#pausedChannelIds.clear();
    }

    watch(models = []) {
        models.forEach((model) => {
            this.track(model);
        });
    }

    @task *watchReconnect() {
        this.reconnectConsumer = this.socket.instance().listener('connect').createConsumer();
        while (true) {
            const { done } = yield this.reconnectConsumer.next();
            if (done) break;
            // Refresh only the visible telemetry assets, with bounded request concurrency.
            const buffers = [...this.buffers.values()].filter((buffer) => buffer.model?.telematics?.last_event_at && typeof buffer.model?.reload === 'function');
            for (let i = 0; i < buffers.length; i += 5) {
                yield Promise.allSettled(
                    buffers.slice(i, i + 5).map(async (buffer) => {
                        const model = await buffer.model.reload();
                        buffer.clear();
                        buffer.add({
                            event: `${getModelName(model)}.location_changed`,
                            created_at: new Date().toISOString(),
                            data: {
                                id: model.id,
                                location: model.location,
                                speed: model.speed,
                                heading: model.heading,
                                additionalData: { position_at: model.telematics?.last_event_at },
                            },
                        });
                    })
                );
            }
        }
    }

    async track(model, options = {}) {
        // Create socket instance
        const socket = this.socket.instance();
        if (this.watchReconnect.isIdle) this.watchReconnect.perform();

        // Get model type and identifier
        const type = getModelName(model);
        const identifier = model.id;

        // Location events to listen for
        const locationEvents = [`${type}.location_changed`, `${type}.simulated_location_changed`, 'position.changed', 'position.simulated'];

        // Listen on the specific channel
        const channelId = options?.channelId ?? `${type}.${identifier}`;
        // Already listening: another subscribe would add a second consumer loop on the same channel
        // (every event buffered again) and another entry in `channels`.
        if (this.#trackedChannelIds.has(channelId)) return;
        this.#trackedChannelIds.add(channelId);
        const channel = socket.subscribe(channelId);

        // Debug output
        debug(`Tracking movement started for ${type} with id ${identifier}${options?.channelId ? ' on channel ' + channelId : ''}`, model);

        // Track the channel
        this.channels = [...this.channels, channel];

        // Listen to the channel for events
        if (channel.state !== 'subscribed') await channel.listener('subscribe').once();

        // Create event buffer for tracking model
        const eventBuffer = this.#getBuffer(channelId, model, options);

        // Get incoming data and console out
        (async () => {
            for await (let output of channel) {
                const { event } = output;

                if (locationEvents.includes(event)) {
                    eventBuffer.add(output);
                    debug(`Socket Event : ${event} : Added to EventBuffer : ${JSON.stringify(output)}`);
                }
            }
        })();
    }
}
