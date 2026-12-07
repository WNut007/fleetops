import Controller from '@ember/controller';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { task } from 'ember-concurrency';
import createNotificationKey from '@fleetbase/ember-core/utils/create-notification-key';
import { groupNotifications, eventKey } from '../../utils/notification-events';

export default class SettingsNotificationsController extends Controller {
    @service intl;
    /**
     * Inject the notifications service.
     *
     * @memberof ConsoleAdminNotificationsController
     */
    @service notifications;

    /**
     * Inject the fetch service.
     *
     * @memberof ConsoleAdminNotificationsController
     */
    @service fetch;

    /**
     * The notification settings value JSON.
     *
     * @memberof ConsoleAdminNotificationsController
     * @var {Object}
     */
    @tracked notificationSettings = {};

    /**
     * Notification transport methods enabled.
     *
     * @memberof ConsoleAdminNotificationsController
     * @var {Array}
     */
    @tracked notificationTransportMethods = ['email', 'sms'];

    /** True once the stored settings are loaded (the settings form baselines then). */
    @tracked settingsLoaded = false;

    /** Set by the route: the registered events and who can receive them. */
    @tracked registry = [];
    @tracked notifiables = [];

    /** cc-review-1 §9: events grouped ออเดอร์ / ระหว่างขนส่ง / อื่น ๆ, each with its Thai name and helper. */
    get groups() {
        return groupNotifications(this.registry).map((group) => ({
            ...group,
            title: this.intl.t(`settings.notifications.groups.${group.key}.title`),
            description: this.intl.t(`settings.notifications.groups.${group.key}.description`),
            events: group.notifications.map((notification) => {
                const key = eventKey(notification.definition);
                const base = `settings.notifications.events.${key}`;
                const known = key && this.intl.exists(`${base}.name`);
                return {
                    notification,
                    key: createNotificationKey(notification.definition, notification.name),
                    name: known ? this.intl.t(`${base}.name`) : notification.name,
                    help: known ? this.intl.t(`${base}.help`) : notification.description,
                };
            }),
        }));
    }

    /** Recipient names: Thai for the order-dependent ("dynamic") recipients. */
    @action recipientLabel(option) {
        const value = String(option?.value ?? '');
        if (!value.startsWith('dynamic:')) return null;
        const key = `settings.notifications.recipients.${value.slice(8)}`;
        return this.intl.exists(key) ? this.intl.t(key) : null;
    }

    /** The muted type hint next to a recipient in the list. */
    @action recipientHint(option) {
        const value = String(option?.value ?? '');
        const type = value.startsWith('dynamic:')
            ? 'dynamic'
            : String(option?.definition ?? '')
                  .split(/[\\/]/)
                  .pop()
                  .toLowerCase();
        const key = `settings.notifications.recipient-types.${type}`;
        return this.intl.exists(key) ? this.intl.t(key) : null;
    }

    @action recipientsOf(key) {
        return this.notificationSettings?.[key]?.notifiables ?? [];
    }

    /** cc-review-1 §9 Layout::Settings::Form: true = saved (the form shows "บันทึกแล้ว"); false keeps the bar. */
    @action async save() {
        try {
            await this.fetch.post('fleet-ops/settings/notification-settings', { notificationSettings: this.notificationSettings });
            return true;
        } catch (error) {
            this.notifications.serverError(error);
            return false;
        }
    }

    /** ยกเลิก in the unsaved bar: back to the stored settings. */
    @action reset() {
        return this.getSettings.perform();
    }

    /**
     * Creates an instance of ConsoleAdminNotificationsController.
     * @memberof ConsoleAdminNotificationsController
     */
    constructor() {
        super(...arguments);
        this.getSettings.perform();
    }

    /**
     * Selectes notifiables for settings.
     *
     * @param {Object} notification
     * @param {Array} notifiables
     * @memberof ConsoleAdminNotificationsController
     */
    @action onSelectNotifiable(notification, notifiables) {
        const notificationKey = createNotificationKey(notification.definition, notification.name);
        const _notificationSettings = { ...this.notificationSettings };
        // a new object per change, so the settings form sees the edit (the old one may be its baseline)
        _notificationSettings[notificationKey] = { ...(_notificationSettings[notificationKey] ?? {}) };

        _notificationSettings[notificationKey].notifiables = notifiables;
        _notificationSettings[notificationKey].definition = notification.definition;
        _notificationSettings[notificationKey].via = notifiables.map((notifiable) => {
            return {
                identifier: notifiable.value,
                methods: this.notificationTransportMethods,
            };
        });

        this.mutateNotificationSettings(_notificationSettings);
    }

    /**
     * Mutates the notification settings property.
     *
     * @param {Object} [_notificationSettings={}]
     * @memberof ConsoleAdminNotificationsController
     */
    mutateNotificationSettings(_notificationSettings = {}) {
        this.notificationSettings = {
            ...this.notificationSettings,
            ..._notificationSettings,
        };
    }

    /**
     * Save notification settings.
     *
     * @memberof ConsoleAdminNotificationsController
     */
    @task *saveSettings() {
        const { notificationSettings } = this;

        try {
            yield this.fetch.post('fleet-ops/settings/notification-settings', { notificationSettings });
            this.notifications.success(this.intl.t('fleetops-ui.js.controllers.settings.notifications.notification-settings-successfully-saved'));
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    /**
     * Get notification settings.
     *
     * @memberof ConsoleAdminNotificationsController
     */
    @task *getSettings() {
        try {
            const { notificationSettings } = yield this.fetch.get('fleet-ops/settings/notification-settings');
            this.notificationSettings = notificationSettings ?? {};
        } catch (error) {
            this.notifications.serverError(error);
        }
        this.settingsLoaded = true;
    }
}
