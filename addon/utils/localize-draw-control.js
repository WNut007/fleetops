import { get, set } from '@ember/object';

/** Text of the Leaflet drawing tool (L.drawLocal) → our translation key under `geofence.draw`. */
const TEXTS = {
    'draw.toolbar.actions.title': 'cancel-title',
    'draw.toolbar.actions.text': 'cancel',
    'draw.toolbar.finish.title': 'finish-title',
    'draw.toolbar.finish.text': 'finish',
    'draw.toolbar.undo.title': 'undo-title',
    'draw.toolbar.undo.text': 'undo',
    'draw.toolbar.buttons.polygon': 'polygon',
    'draw.toolbar.buttons.rectangle': 'rectangle',
    'draw.toolbar.buttons.circle': 'circle',
    'draw.handlers.circle.tooltip.start': 'circle-start',
    'draw.handlers.circle.radius': 'radius',
    'draw.handlers.polygon.tooltip.start': 'polygon-start',
    'draw.handlers.polygon.tooltip.cont': 'polygon-continue',
    'draw.handlers.polygon.tooltip.end': 'polygon-end',
    'draw.handlers.polyline.error': 'crossing',
    'draw.handlers.rectangle.tooltip.start': 'rectangle-start',
    'draw.handlers.simpleshape.tooltip.end': 'release',
    'edit.toolbar.actions.save.title': 'save-title',
    'edit.toolbar.actions.save.text': 'save',
    'edit.toolbar.actions.cancel.title': 'cancel-edit-title',
    'edit.toolbar.actions.cancel.text': 'cancel',
    'edit.toolbar.actions.clearAll.title': 'clear-title',
    'edit.toolbar.actions.clearAll.text': 'clear',
    'edit.toolbar.buttons.edit': 'edit',
    'edit.toolbar.buttons.editDisabled': 'edit-none',
    'edit.toolbar.buttons.remove': 'remove',
    'edit.toolbar.buttons.removeDisabled': 'remove-none',
    'edit.handlers.edit.tooltip.text': 'edit-help',
    'edit.handlers.edit.tooltip.subtext': 'edit-undo',
    'edit.handlers.remove.tooltip.text': 'remove-help',
};

/**
 * The drawing tool ships its own English texts in one global object, read when the toolbar and its hints are drawn.
 * Call before the control is created.
 */
export default function localizeDrawControl(drawLocal, intl) {
    if (!drawLocal) return;
    for (const [path, key] of Object.entries(TEXTS)) {
        if (typeof get(drawLocal, path) === 'string') set(drawLocal, path, intl.t(`geofence.draw.${key}`));
    }
}
