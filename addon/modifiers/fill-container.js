import { modifier } from 'ember-modifier';

/**
 * Sizes the element to its parent and keeps it sized: a ResizeObserver on the parent follows every later change
 * (dashboard grid settling, sidebar collapse, window resize, theme / font swaps), then calls onResize so a Leaflet
 * map can re-measure (invalidateSize). Replaces set-container-dimensions on maps, which pinned the size the parent
 * had at insert time and left the rest of a wider card grey.
 *
 *   <LeafletMap {{fill-container this.onContainerResize}} … />
 */
export default modifier(function fillContainer(element, [onResize]) {
    const parent = element.parentElement;
    if (!parent) return;

    let frame = 0;
    let lastWidth = -1;
    let lastHeight = -1;
    const apply = () => {
        frame = 0;
        const width = parent.clientWidth;
        const height = parent.clientHeight;
        if (width === lastWidth && height === lastHeight) return;
        lastWidth = width;
        lastHeight = height;
        element.style.width = `${width}px`;
        element.style.height = `${height}px`;
        if (typeof onResize === 'function') onResize({ width, height });
    };

    apply();
    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => {
        if (frame) cancelAnimationFrame(frame);
        frame = requestAnimationFrame(apply);
    });
    observer.observe(parent);

    return () => {
        observer.disconnect();
        if (frame) cancelAnimationFrame(frame);
    };
});
