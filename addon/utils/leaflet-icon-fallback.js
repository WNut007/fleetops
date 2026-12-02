/**
 * Marker images that fail to load show a drawn icon instead of their alt text ("Marker" / "Mark…").
 *
 * Installed once on the Leaflet global (load-leaflet-assets initializer and the plugin loader), so it covers every
 * map: the live map, the dashboard Live Fleet widget (ember-leaflet's {{icon}} helper) and any later one.
 * The API already points upstream flb-assets URLs at bundled copies (server BundledAssets); this is the second line,
 * for socket updates carrying an old URL or any image that cannot load.
 * The drawings match server/resources/bundled-assets (vehicle-car.svg, place.svg).
 */
const VEHICLE_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="19" y="6" width="26" height="52" rx="9" fill="#1F3A5F" stroke="#FFFFFF" stroke-width="2.5"/><path d="M23.5 21.5c3.5-3 13.5-3 17 0l-2 7.5h-13z" fill="#BFD4EA"/><rect x="25.5" y="30" width="13" height="13" rx="2" fill="#2B4E7A"/><path d="M25.5 45h13l1 4.5c-4.5 2-10.5 2-15 0z" fill="#BFD4EA"/></svg>';
const PLACE_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#1F3A5F"/><rect x="4" y="3.5" width="5" height="9" fill="#FFFFFF"/><rect x="9.5" y="7" width="3" height="5.5" fill="#FFFFFF"/></svg>';

export const VEHICLE_FALLBACK_ICON = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(VEHICLE_SVG)}`;
export const PLACE_FALLBACK_ICON = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(PLACE_SVG)}`;

/** The fallback for a marker image of this size / URL: places are the small (≤ 16 px) or place-icons ones. */
export function fallbackIconFor(img) {
    const src = String(img?.getAttribute?.('src') ?? '');
    // The intended size, not the rendered one (a broken image renders at its alt text's size): Leaflet sets style.width.
    const size = parseInt(img?.style?.width, 10) || Number(img?.getAttribute?.('width')) || 0;
    return src.includes('place-icons') || (size > 0 && size <= 16) ? PLACE_FALLBACK_ICON : VEHICLE_FALLBACK_ICON;
}

function onIconError(event) {
    const img = event.currentTarget;
    img.removeEventListener('error', onIconError);
    img.alt = '';
    img.src = fallbackIconFor(img);
}

export default function installLeafletIconFallback(L = window.L) {
    const Icon = L?.Icon;
    if (!Icon?.prototype || Icon.prototype.__scIconFallback) {
        return false;
    }

    const createImg = Icon.prototype._createImg;
    Icon.prototype._createImg = function (src, el) {
        const img = createImg.call(this, src, el);
        if (img && img.tagName === 'IMG') {
            img.addEventListener('error', onIconError);
        }
        return img;
    };
    Icon.prototype.__scIconFallback = true;

    // Leaflet's default alt text is "Marker": a broken image showed it on the map. Markers that pass their own alt
    // (places: the address) keep it for screen readers; the fallback clears it once the image fails.
    if (L.Marker?.prototype?.options && L.Marker.prototype.options.alt === 'Marker') {
        L.Marker.prototype.options.alt = '';
    }
    return true;
}
