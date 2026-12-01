import config from 'ember-get-config';
import { isLatitude, isLongitude, isZoom, toCoordinate } from './map-default-view';

/** Last-resort map centre when the IP lookup is off and nothing else placed the map. */
export const BANGKOK = Object.freeze({ latitude: 13.7563, longitude: 100.5018 });

/**
 * Whether the console may send the user's IP to a third-party geo-IP service (ember-core's
 * lookupUserIp: json.geoiplookup.io / ipapi.co). Off unless the host app sets `location.ipLookup`
 * (runtime key IP_LOOKUP_ENABLED). When off, nothing guesses the user's position in the background:
 * maps centre on the company's default view, live data or the configured default, and the browser's
 * geolocation is used only when the user asks for "my location".
 *
 * @param {Object} [appConfig]
 * @return {Boolean}
 */
export function ipLookupEnabled(appConfig = config) {
    const value = appConfig?.location?.ipLookup;
    return value === true || value === 1 || value === '1' || value === 'true';
}

/**
 * The deployment's configured default map centre (`location.defaultCenter`), or null.
 *
 * @param {Object} [appConfig]
 * @return {{latitude: Number, longitude: Number, zoom: Number|null}|null}
 */
export function configuredDefaultCenter(appConfig = config) {
    const center = appConfig?.location?.defaultCenter ?? {};
    const latitude = toCoordinate(center.latitude);
    const longitude = toCoordinate(center.longitude);
    if (!isLatitude(latitude) || !isLongitude(longitude)) {
        return null;
    }

    const zoom = toCoordinate(center.zoom);
    return { latitude, longitude, zoom: isZoom(zoom) ? zoom : null };
}
