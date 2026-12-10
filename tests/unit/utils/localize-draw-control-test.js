import { module, test } from 'qunit';
import localizeDrawControl from '@fleetbase/fleetops-engine/utils/localize-draw-control';

module('Unit | Utility | localize-draw-control', function () {
    test('it replaces the texts the drawing tool has and ignores the ones it does not', function (assert) {
        const drawLocal = { edit: { toolbar: { actions: { save: { title: 'Save changes', text: 'Save' } } } } };

        localizeDrawControl(drawLocal, { t: (key) => key });
        localizeDrawControl(undefined, { t: (key) => key });

        assert.deepEqual(drawLocal, { edit: { toolbar: { actions: { save: { title: 'geofence.draw.save-title', text: 'geofence.draw.save' } } } } });
    });
});
