/**
 * Resolve a Ship Code theme token (html[data-theme] CSS variable, see ember-ui layout/themes.css) to a colour
 * string for canvas / Chart.js / Leaflet, which cannot read CSS variables. Falls back when the token is missing
 * (tests, no document).
 *
 *   themeColor('--accent', '#2e4d6b')        -> '#2e4d6b' (Slate) / '#1f4d2b' (Light Paper) / '#5fd49a' (Midnight)
 *   withAlpha('#2e4d6b', 0.2)                -> 'rgba(46, 77, 107, 0.2)'
 */
export function themeColor(token, fallback = null) {
    try {
        const value = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
        return value || fallback;
    } catch {
        return fallback;
    }
}

export function withAlpha(color, alpha) {
    const hex = String(color ?? '').trim();
    const m = hex.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) {
        // rgb()/rgba(): replace or add the alpha channel
        const rgb = hex.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
        return rgb ? `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${alpha})` : hex;
    }
    const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export default themeColor;
