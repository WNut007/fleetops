/**
 * Keeps fitted map content clear of the on-map control groups (map/toolbar: the vertical stack at the top left of
 * the live map). Leaflet's fitBounds/flyToBounds take paddingTopLeft / paddingBottomRight; this raises the top-left
 * padding to at least the controls' right edge + a 12px gap, so markers framed by a fit never start under a control.
 * Maps without the controls (order details, dashboards) are returned unchanged.
 */
export const CONTROL_GAP = 12;

/**
 * [x, y] padding that clears the control stack of the map's live map container, or null when there is none.
 *
 * @param {L.Map} map
 * @return {Array<Number>|null}
 */
export function controlClearance(map) {
    const container = map?.getContainer?.();
    const host = container?.closest?.('.next-map-container');
    const controls = host?.querySelector?.('.sc-map-controls');
    if (!container || !controls) return null;

    const mapBox = container.getBoundingClientRect();
    const box = controls.getBoundingClientRect();
    if (!box.width || !box.height) return null;

    return [Math.max(0, Math.round(box.right - mapBox.left + CONTROL_GAP)), CONTROL_GAP];
}

/**
 * Fit options with the top-left padding raised to clear the controls. `padding` (both corners) is split into the
 * two corner paddings, since Leaflet ignores it once a corner padding is given.
 *
 * @param {L.Map} map
 * @param {Object} options Leaflet fit options
 * @return {Object}
 */
export default function clearOfControls(map, options = {}) {
    const clearance = controlClearance(map);
    if (!clearance) return options;

    const { padding, ...rest } = options;
    const topLeft = rest.paddingTopLeft ?? padding ?? [0, 0];
    const result = { ...rest, paddingTopLeft: [Math.max(topLeft[0] ?? 0, clearance[0]), Math.max(topLeft[1] ?? 0, clearance[1])] };
    if (!result.paddingBottomRight && padding) result.paddingBottomRight = padding;

    return result;
}
