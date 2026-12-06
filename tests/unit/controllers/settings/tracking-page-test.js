import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import { flattenSettings } from '@fleetbase/fleetops-engine/controllers/settings/tracking-page';

module('Unit | Controller | settings/tracking-page', function (hooks) {
    setupTest(hooks);

    test('flattenSettings gives one key per field (the save bar counts fields)', function (assert) {
        assert.deepEqual(flattenSettings({ org_page: { enabled: true, slug: 'acme' }, branding: { locales: ['th-th'], accent: null } }), {
            'org_page.enabled': true,
            'org_page.slug': 'acme',
            'branding.locales': ['th-th'],
            'branding.accent': null,
        });
        assert.deepEqual(flattenSettings(null), {});
    });

    test('load keeps a copy for Cancel; reset brings it back; read-only keys stay out of the form', function (assert) {
        const controller = this.owner.lookup('controller:settings/tracking-page');
        controller.load({ org_page: { enabled: true, slug: 'acme' }, branding: { accent: '#1F5FA8' }, sms_available: true, admin: {} });

        assert.true(controller.isReady);
        assert.notOk('sms_available' in controller.formValues);
        assert.notOk(Object.keys(controller.formValues).some((key) => key.startsWith('admin')));

        controller.update('org_page.slug', 'other');
        assert.strictEqual(controller.formValues['org_page.slug'], 'other');

        controller.reset();
        assert.strictEqual(controller.formValues['org_page.slug'], 'acme');
        assert.true(controller.smsAvailable);
    });

    test('the contrast tag shows one decimal', function (assert) {
        const controller = this.owner.lookup('controller:settings/tracking-page');
        controller.load({ branding: { accent: '#1F5FA8' } });

        assert.true(/^\d+\.\d$/.test(controller.accentContrastShort));
    });

    test('a failed load is not ready', function (assert) {
        const controller = this.owner.lookup('controller:settings/tracking-page');
        controller.load(null);

        assert.false(controller.isReady);
        assert.true(controller.loadFailed);
    });
});
