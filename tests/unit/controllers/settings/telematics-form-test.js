import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';
import Service from '@ember/service';

// cc-review-1 §9: the Telematics page uses Layout::Settings::Form — save() returns true / false for the form,
// reset() reloads the stored values, read-only users cannot save.
const SETTINGS = {
    event_retention_days: 30,
    position_retention_days: 90,
    preferences: { event_retention_days: null, position_retention_days: 120 },
    defaults: { event_retention_days: 30, position_retention_days: 90 },
    policy: { max_event_retention_days: 365, max_position_retention_days: 0 },
};

module('Unit | Controller | settings/telematics (settings form)', function (hooks) {
    setupTest(hooks);

    hooks.beforeEach(function () {
        const posts = (this.posts = []);
        this.owner.register(
            'service:fetch',
            class extends Service {
                get() {
                    return Promise.resolve(SETTINGS);
                }
                post(url, body) {
                    posts.push([url, body]);
                    return Promise.resolve({ ...SETTINGS, preferences: { ...body } });
                }
            }
        );
        this.owner.register(
            'service:notifications',
            class extends Service {
                errors = [];
                success() {}
                serverError(error) {
                    this.errors.push(error);
                }
            }
        );
        this.can = true;
        const ctx = this;
        this.owner.register(
            'service:abilities',
            class extends Service {
                cannot() {
                    return !ctx.can;
                }
            }
        );
    });

    test('save posts the payload and tells the form it saved', async function (assert) {
        const controller = this.owner.lookup('controller:settings/telematics');
        await controller.getSettings.perform();
        controller.setUseDefaultEventRetention(false);
        controller.eventRetentionDays = 45;

        assert.true(await controller.save());
        assert.deepEqual(this.posts, [['fleet-ops/settings/telematics-settings', { event_retention_days: 45, position_retention_days: 90 }]]);
    });

    test('a read-only user cannot save', async function (assert) {
        this.can = false;
        const controller = this.owner.lookup('controller:settings/telematics');
        await controller.getSettings.perform();

        assert.true(controller.cannotUpdate);
        assert.false(await controller.save());
        assert.strictEqual(this.posts.length, 0);
    });

    test('reset reloads the stored values; the row help includes the administrator limit', async function (assert) {
        const controller = this.owner.lookup('controller:settings/telematics');
        await controller.getSettings.perform();
        controller.positionRetentionDays = 7;

        await controller.reset();

        assert.strictEqual(controller.positionRetentionDays, 90);
        assert.false(controller.useDefaultPositionRetention, 'a stored preference is not the system default');
        assert.ok(controller.eventRetentionHelp.length > 0);
    });
});
