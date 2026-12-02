/**
 * 8-point compass direction for a heading in degrees (0 = north, clockwise): n, ne, e, se, s, sw, w, nw.
 * Returns null for a missing / non-numeric heading.
 */
export const COMPASS_POINTS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];

export default function compassPoint(heading) {
    if (heading === null || heading === undefined || heading === '') {
        return null;
    }
    const deg = Number(heading);
    if (!Number.isFinite(deg)) {
        return null;
    }
    const normalized = ((deg % 360) + 360) % 360;
    return COMPASS_POINTS[Math.round(normalized / 45) % 8];
}
