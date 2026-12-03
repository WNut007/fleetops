import { join } from '@ember/runloop';
import { debug } from '@ember/debug';
import { computeBearing, createTrackingMarker } from '../components/leaflet-tracking-marker';
import installLeafletIconFallback, { VEHICLE_FALLBACK_ICON } from './leaflet-icon-fallback';
import mapChip from './map-chip';

const DEFAULT_PLACE_ICON = '/engines-dist/images/building-marker.png';

/** GeoJSON point -> [lat, lng], [0, 0] when missing (same as the point-to-coordinates helper). */
export function pointToLatLng(point) {
    let [longitude, latitude] = [0, 0];
    if (point && Array.isArray(point.coordinates)) {
        [longitude, latitude] = point.coordinates;
    }
    return [latitude, longitude];
}

/** What a marker's hover chip says: icon, name and a short extra (plate / vehicle). */
export function markerChipContent(type, record) {
    if (type === 'vehicle') {
        const name = record.displayName ?? record.display_name ?? record.name ?? record.public_id;
        return { icon: 'truck', text: name, sub: record.plate_number };
    }
    if (type === 'driver') {
        return { icon: 'user', text: record.name ?? record.public_id, sub: record.vehicle_name };
    }
    return { icon: 'buildings', text: record.name || record.address || record.public_id };
}

/** Hover chip above the marker, never on it (half the icon + 4px gap); shown after 150 ms by CSS. */
export function chipTooltipOptions(size) {
    return { permanent: false, sticky: false, direction: 'top', offset: [0, -(size / 2 + 4)], className: 'sc-map-tip', opacity: 1 };
}

/**
 * The live map's driver, vehicle and place markers, created and updated directly in Leaflet.
 *
 * They used to be ember-leaflet components, one per marker, each with its own child
 * components and modifiers: rendering ~300 markers took 3-4 s of main-thread time on the
 * first load. Here a marker costs a few Leaflet calls. Behaviour is kept: the same marker
 * classes and options, `add`/`click` reported through the live map's `trigger` (so its
 * handlers and universe events still run), tooltips rendered only when opened, and marker
 * updates for location, heading and icon when the record changes.
 *
 * Hover shows a small chip (utils/map-chip), built only when the tooltip opens; a click is
 * reported to the live map, which opens the driver / vehicle / place card popup.
 */
export default class LiveMapMarkers {
    #markers = { driver: new Map(), vehicle: new Map(), place: new Map() };

    /**
     * @param {Object} options
     * @param {L.Map} options.map
     * @param {Function} options.trigger           live map trigger(name, record, event)
     */
    constructor({ map, trigger }) {
        this.map = map;
        this.trigger = trigger;
        this.L = window.leaflet || window.L;
    }

    sync({ drivers = [], vehicles = [], places = [] }) {
        if (!this.map) return;
        this.#syncType('driver', drivers);
        this.#syncType('vehicle', vehicles);
        this.#syncType('place', places);
    }

    destroy() {
        for (const markers of Object.values(this.#markers)) {
            for (const entry of markers.values()) {
                const layer = entry.layer;
                layer.remove();
                // The tooltip/popup callbacks and listeners close over the record and the live map.
                layer.unbindTooltip?.();
                layer.unbindPopup?.();
                layer.off();
            }
            markers.clear();
        }
        this.map = null;
        this.trigger = null;
    }

    #syncType(type, records) {
        const markers = this.#markers[type];
        const seen = new Set();

        for (const record of Array.from(records ?? [])) {
            if (!record) continue;
            const key = record.id ?? record.public_id;
            if (key == null || seen.has(key)) continue;
            seen.add(key);

            // One bad record must not stop the rest of the markers from being drawn.
            try {
                const entry = markers.get(key);
                if (entry && entry.record === record) {
                    this.#update(type, entry);
                } else {
                    if (entry) entry.layer.remove();
                    markers.set(key, this.#create(type, record));
                }
            } catch (error) {
                debug(`[LiveMapMarkers] ${type} ${key}: ${error.message}`);
            }
        }

        for (const [key, entry] of markers) {
            if (!seen.has(key)) {
                entry.layer.remove();
                markers.delete(key);
            }
        }
    }

    #iconUrl(type, record) {
        if (type === 'driver') return record.vehicle_avatar || VEHICLE_FALLBACK_ICON;
        if (type === 'vehicle') return record.avatar_url || VEHICLE_FALLBACK_ICON;
        return record.avatar_url || DEFAULT_PLACE_ICON;
    }

    #size(type) {
        return type === 'place' ? 16 : 24;
    }

    #icon(type, iconUrl) {
        const size = this.#size(type);
        installLeafletIconFallback(this.L);
        return this.L.icon({ iconUrl, iconSize: [size, size] });
    }

    #create(type, record) {
        const L = this.L;
        const location = pointToLatLng(record.location);
        const iconUrl = this.#iconUrl(type, record);
        const icon = this.#icon(type, iconUrl);
        const event = type === 'driver' ? 'Driver' : type === 'vehicle' ? 'Vehicle' : 'Place';
        let layer;

        if (type === 'place') {
            // no title attribute: the browser's own tooltip would show next to the chip
            layer = L.marker(location, { icon, riseOnHover: true, alt: record.name || record.address || '', draggable: false });
        } else {
            const rotationAngle = record.heading;
            const bearingAngle = rotationAngle ?? computeBearing([0, 0], location);
            layer = createTrackingMarker(location, { icon, draggable: false, rotationAngle, publicId: record.public_id, bearingAngle });
            layer.on('movestart', (e) => join(() => this.#movestart(e)));
        }
        layer.bindTooltip(() => mapChip(markerChipContent(type, record)), chipTooltipOptions(this.#size(type)));

        layer.on('add', (e) => join(() => this.trigger(`on${event}Added`, record, e)));
        layer.on('click', (e) => join(() => this.trigger(`on${event}Clicked`, record, e)));
        layer.addTo(this.map);

        return { record, layer, iconUrl, location, heading: record.heading };
    }

    #update(type, entry) {
        const { record, layer } = entry;

        const location = pointToLatLng(record.location);
        if (location[0] !== entry.location[0] || location[1] !== entry.location[1]) {
            entry.location = location;
            layer.setLatLng(location);
        }

        const iconUrl = this.#iconUrl(type, record);
        if (iconUrl !== entry.iconUrl) {
            entry.iconUrl = iconUrl;
            layer.setIcon(this.#icon(type, iconUrl));
        }

        if (type !== 'place' && record.heading !== entry.heading) {
            entry.heading = record.heading;
            if (record.heading != null && typeof layer.setRotationAngle === 'function') {
                layer.setRotationAngle(record.heading);
            }
        }
    }

    /** Turn a tracking marker toward where it is sliding (as the tracking-marker component did). */
    #movestart(event) {
        const marker = event.target;
        const previousPosition = marker._previousPosition;
        const position = marker._nextPosition;
        if (!position) return;
        const moving = previousPosition?.[0] !== position[0] && previousPosition?.[1] !== position[1];

        marker.setRotationOrigin('center');
        if (moving) {
            marker.setRotationAngle(computeBearing(previousPosition, position));
        }
    }
}
