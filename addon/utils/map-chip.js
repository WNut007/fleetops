import { BOOTSTRAP_ICONS } from '@fleetbase/ember-ui/utils/bootstrap-icons';
import { resolveIconName } from '@fleetbase/ember-ui/utils/icon-names';
import escapeHtml from './escape-html';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The same drawing as <PhIcon>, as an SVG string (for Leaflet tooltips built as HTML). */
export function phIconHtml(name, size = 14) {
    const iconName = resolveIconName(name);
    const shapes = BOOTSTRAP_ICONS[iconName];
    if (!shapes) return '';
    const paths = shapes.map(({ d, rule }) => `<path d="${d}"${rule ? ` fill-rule="${rule}"` : ''}/>`).join('');
    return `<svg xmlns="${SVG_NS}" viewBox="0 0 16 16" fill="currentColor" width="${size}" height="${size}" class="ph-icon ph-${name} bi bi-${iconName}" aria-hidden="true" focusable="false">${paths}</svg>`;
}

/** The text of a marker chip: "name · sub", the sub only when it adds something. */
export function mapChipText({ text, sub } = {}) {
    const main = String(text ?? '').trim();
    const extra = String(sub ?? '').trim();
    return extra && extra !== main ? `${main} · ${extra}` : main;
}

/**
 * The marker hover chip (phase 3 part 2 B): a small themed label, optional 14px icon, one line with an ellipsis
 * (styles: fleetops-engine.css "Map tooltips and popups"). Built as DOM only when the tooltip opens.
 *
 * @param {Object} options { icon, text, sub }
 * @return {HTMLElement}
 */
export default function mapChip({ icon, text, sub } = {}) {
    const el = document.createElement('span');
    el.className = 'sc-map-chip';
    el.innerHTML = `${icon ? phIconHtml(icon) : ''}<span class="sc-map-chip-text">${escapeHtml(mapChipText({ text, sub }))}</span>`;
    return el;
}
