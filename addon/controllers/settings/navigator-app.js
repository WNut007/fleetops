import Controller from '@ember/controller';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { task } from 'ember-concurrency';

export const ENTITY_FIELDS = ['name', 'description', 'sku', 'height', 'width', 'length', 'weight', 'declared_value', 'sale_price'];
const ONBOARD_DEFAULTS = { enableDriverOnboardFromApp: false, driverOnboardAppMethod: 'invite', driverMustProvideOnboardDocuments: false, requiredOnboardDocuments: [] };

/**
 * cc-review-1 §9: แอปคนขับ is one settings form — driver onboarding and driver item editing save together on บันทึก
 * (two endpoints). Store app review access stays a separate section: its buttons act immediately.
 */
export default class SettingsNavigatorAppController extends Controller {
    @service fetch;
    @service store;
    @service currentUser;
    @service notifications;
    @service intl;

    @tracked settingsLoaded = false;
    @tracked onboard = { ...ONBOARD_DEFAULTS };
    @tracked entityEditing = {};
    @tracked orderConfigs = [];
    @tracked selectedOrderConfigId = null;

    entityFields = ENTITY_FIELDS;

    get formValues() {
        return { onboard: this.onboard, entityEditing: this.entityEditing };
    }

    get onboardMethodOptions() {
        return ['invite', 'button'].map((value) => ({ value, label: this.intl.t(`settings.navigator-app.onboard-method-${value}`) }));
    }

    get selectedEditing() {
        return this.entityEditing?.[this.selectedOrderConfigId] ?? { is_editable: false, editable_entity_fields: [] };
    }

    get entityFieldRows() {
        const editable = this.selectedEditing.editable_entity_fields ?? [];
        return ENTITY_FIELDS.map((field) => ({ field, label: this.intl.t(`settings.navigator-app.entity-fields.${field}`), checked: editable.includes(field) }));
    }

    @task *load() {
        try {
            const [onboard, editing, configs] = yield Promise.all([
                this.fetch.get(`fleet-ops/settings/driver-onboard-settings/${this.currentUser.companyId}`),
                this.fetch.get('fleet-ops/settings/entity-editing-settings'),
                this.store.findAll('order-config').catch(() => []),
            ]);
            const stored = onboard?.driverOnboardSettings;
            this.onboard = { ...ONBOARD_DEFAULTS, ...(stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}) };
            const map = editing?.entityEditingSettings;
            this.entityEditing = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
            this.orderConfigs = (configs?.toArray?.() ?? [...(configs ?? [])]).map((c) => ({ id: c.id, name: c.name }));
            if (!this.orderConfigs.some((c) => c.id === this.selectedOrderConfigId)) this.selectedOrderConfigId = this.orderConfigs[0]?.id ?? null;
        } catch (error) {
            this.notifications.serverError(error);
        }
        this.settingsLoaded = true;
    }

    setOnboard(patch) {
        this.onboard = { ...this.onboard, ...patch };
    }

    setEditing(patch) {
        const id = this.selectedOrderConfigId;
        if (!id) return;
        this.entityEditing = { ...this.entityEditing, [id]: { ...this.selectedEditing, ...patch } };
    }

    @action toggleOnboard(enableDriverOnboardFromApp) {
        this.setOnboard({ enableDriverOnboardFromApp });
    }

    @action selectOnboardMethod(driverOnboardAppMethod) {
        this.setOnboard({ driverOnboardAppMethod });
    }

    @action toggleOnboardDocuments(driverMustProvideOnboardDocuments) {
        this.setOnboard({ driverMustProvideOnboardDocuments });
    }

    @action onOnboardDocumentsChanged(documents) {
        this.setOnboard({ requiredOnboardDocuments: (documents ?? []).filter((name) => typeof name === 'string') });
    }

    @action selectOrderConfig(id) {
        this.selectedOrderConfigId = id;
    }

    @action toggleEditable(is_editable) {
        this.setEditing({ is_editable });
    }

    @action toggleField(field, checked) {
        const current = (this.selectedEditing.editable_entity_fields ?? []).filter((f) => f !== field);
        this.setEditing({ editable_entity_fields: checked ? [...current, field] : current });
    }

    /** Layout::Settings::Form: true = saved (the form shows "บันทึกแล้ว"); false keeps the bar. */
    @action async save() {
        try {
            await this.fetch.post('fleet-ops/settings/driver-onboard-settings', { driverOnboardSettings: this.onboard });
            await this.fetch.post('fleet-ops/settings/entity-editing-settings', { entityEditingSettings: this.entityEditing });
            return true;
        } catch (error) {
            this.notifications.serverError(error);
            return false;
        }
    }

    @action reset() {
        return this.load.perform();
    }
}
