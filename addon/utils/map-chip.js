import { PHOSPHOR_PATHS } from '@fleetbase/ember-ui/utils/phosphor-paths';
import escapeHtml from './escape-html';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** A Phosphor icon as an inline SVG string (for Leaflet tooltips built as HTML). */
export function phIconHtml(name, size = 14) {
    const path = PHOSPHOR_PATHS[name];
    if (!path) return '';
    return `<svg xmlns="${SVG_NS}" viewBox="0 0 256 256" fill="currentColor" width="${size}" height="${size}" class="ph-icon ph-${name}" aria-hidden="true" focusable="false"><path d="${path}"/></svg>`;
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
