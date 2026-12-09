import { modifier } from 'ember-modifier';

const GAP = 4;
const EDGE = 8;

/** Every ancestor that clips its content (the grid's scroll frame, a maximised section body, a panel). */
function clippingAncestors(element) {
    const list = [];
    for (let node = element?.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (/(auto|scroll|hidden|clip)/.test(style.overflowX + style.overflowY)) list.push(node);
    }
    return list;
}

/**
 * Place a popup that lives in the shared top layer (the dropdown wormhole) against its anchor, with
 * position: fixed so no scroll frame can clip it. Below the anchor unless only the space above can hold it;
 * kept inside the window; at least as wide as the anchor. Exported for tests.
 */
export function placeFloat(element, anchor) {
    const a = anchor.getBoundingClientRect();
    const roomBelow = window.innerHeight - a.bottom - EDGE - GAP;
    const roomAbove = a.top - EDGE - GAP;
    // a long list scrolls inside the popup instead of running off the window (never taller than its own CSS cap)
    if (element.dataset.cssMaxHeight === undefined) element.dataset.cssMaxHeight = String(parseFloat(getComputedStyle(element).maxHeight) || '');
    const cap = Number(element.dataset.cssMaxHeight) || Infinity;
    element.style.position = 'fixed';
    element.style.minWidth = `${Math.round(a.width)}px`;
    element.style.maxHeight = '';
    const natural = Math.min(cap, element.scrollHeight);
    const below = roomBelow >= natural || roomBelow >= roomAbove;
    const height = Math.min(natural, Math.max(120, below ? roomBelow : roomAbove));
    element.style.maxHeight = `${Math.round(height)}px`;
    const width = element.offsetWidth;
    const top = below ? a.bottom + GAP : Math.max(EDGE, a.top - GAP - element.offsetHeight);
    const left = Math.max(EDGE, Math.min(a.left, window.innerWidth - width - EDGE));
    element.style.top = `${Math.round(top)}px`;
    element.style.left = `${Math.round(left)}px`;
    element.dataset.placement = below ? 'bottom' : 'top';
}

/** true when the anchor has been scrolled out of the visible part of its scroll frames */
export function anchorHidden(anchor) {
    const a = anchor.getBoundingClientRect();
    if (a.width === 0 && a.height === 0) return true;
    for (const node of clippingAncestors(anchor)) {
        const c = node.getBoundingClientRect();
        if (a.bottom <= c.top + 1 || a.top >= c.bottom - 1 || a.right <= c.left + 1 || a.left >= c.right - 1) return true;
    }
    return false;
}

/**
 * {{ig-float anchorElement onLost=fn}}: keeps a top-layer popup on its anchor while the page or any frame
 * scrolls or the window resizes; calls onLost when the anchor scrolls out of view (the popup then closes).
 */
export default modifier(function igFloat(element, [anchor], { onLost }) {
    if (!anchor) return;
    let frame = null;
    const update = (event) => {
        if (event?.type === 'scroll' && element.contains(event.target)) return; // the popup's own list
        if (frame) cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
            frame = null;
            if (!element.isConnected) return;
            if (anchorHidden(anchor)) return onLost?.();
            placeFloat(element, anchor);
        });
    };
    placeFloat(element, anchor);
    document.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
        if (frame) cancelAnimationFrame(frame);
        document.removeEventListener('scroll', update, true);
        window.removeEventListener('resize', update);
    };
});
