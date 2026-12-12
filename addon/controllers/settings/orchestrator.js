import Controller from '@ember/controller';
import { inject as service } from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { task } from 'ember-concurrency';

/**
 * Settings::OrchestratorController
 *
 * Manages the Orchestrator settings page at /settings/orchestrator.
 * Loads current settings, presents the engine selector dropdown (populated
 * from the allocation-engine registry), and saves changes.
 *
 * Route planning rules (F4 decisions, 13 Dec 2026): at most 8 h driving a day, a 30 min rest after 4 h of
 * continuous driving, default hours for drivers with no schedule, and one company depot where next-day
 * routes start and end. Times are stored in seconds; the depot is a company place.
 */
export default class SettingsOrchestratorController extends Controller {
    @service fetch;
    @service store;
    @service notifications;
    @service intl;
    @service('orchestration-engine') engineRegistry;

    @tracked allocationEngine = 'greedy';
    @tracked serverEngines = null;
    @tracked autoAllocateOnCreate = false;
    @tracked autoReallocateOnComplete = false;
    @tracked maxDrivingSecondsPerDay = 28800;
    @tracked maxContinuousDrivingSeconds = 14400;
    @tracked drivingBreakSeconds = 1800;
    @tracked defaultShiftStart = '08:00';
    @tracked defaultShiftEnd = '18:00';
    @tracked depotPlaceUuid = null;
    @tracked depotPlace = null;
    @tracked balanceWorkload = false;
    @tracked isLoading = false;

    /**
     * Engine options for the selector dropdown.
     * Populated from the engines registered on the server (the ones a run can
     * actually use), falling back to the frontend allocation-engine registry.
     */
    get engineOptions() {
        return this.serverEngines ?? this.engineRegistry.availableEngines;
    }

    get payload() {
        return {
            allocation_engine: this.allocationEngine,
            auto_allocate_on_create: this.autoAllocateOnCreate,
            auto_reallocate_on_complete: this.autoReallocateOnComplete,
            max_driving_seconds_per_day: this.maxDrivingSecondsPerDay,
            max_continuous_driving_seconds: this.maxContinuousDrivingSeconds,
            driving_break_seconds: this.drivingBreakSeconds,
            default_shift_start: this.defaultShiftStart,
            default_shift_end: this.defaultShiftEnd,
            depot_place_uuid: this.depotPlaceUuid,
            balance_workload: this.balanceWorkload,
        };
    }

    @task *loadSettings() {
        this.isLoading = true;
        try {
            const [settings, engines] = yield Promise.all([this.fetch.get('fleet-ops/settings/orchestrator-settings'), this.fetch.get('fleet-ops/orchestrator/engines').catch(() => null)]);
            this.serverEngines = engines?.engines ?? null;
            this.allocationEngine = settings.allocation_engine ?? 'greedy';
            this.autoAllocateOnCreate = settings.auto_allocate_on_create ?? false;
            this.autoReallocateOnComplete = settings.auto_reallocate_on_complete ?? false;
            this.maxDrivingSecondsPerDay = settings.max_driving_seconds_per_day ?? 28800;
            this.maxContinuousDrivingSeconds = settings.max_continuous_driving_seconds ?? 14400;
            this.drivingBreakSeconds = settings.driving_break_seconds ?? 1800;
            this.defaultShiftStart = settings.default_shift_start ?? '08:00';
            this.defaultShiftEnd = settings.default_shift_end ?? '18:00';
            this.depotPlaceUuid = settings.depot_place_uuid ?? null;
            const depot = settings.depot;
            this.depotPlace = depot ? { id: depot.public_id, uuid: depot.uuid, public_id: depot.public_id, name: depot.name, address: depot.address } : null;
            this.balanceWorkload = settings.balance_workload ?? false;
        } catch (error) {
            this.notifications.serverError(error);
        } finally {
            this.isLoading = false;
        }
    }

    @task *saveSettings() {
        try {
            yield this.fetch.post('fleet-ops/settings/orchestrator-settings', this.payload);
            this.notifications.success(this.intl.t('orchestrator.settings-saved'));
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    /** Layout::Settings::Form: save, then the form re-baselines and shows "บันทึกแล้ว"; false keeps the bar. */
    @action async save() {
        try {
            await this.fetch.post('fleet-ops/settings/orchestrator-settings', this.payload);
            return true;
        } catch (error) {
            this.notifications.serverError(error);
            return false;
        }
    }

    /** ยกเลิก in the unsaved bar: back to the stored settings. */
    @action reset() {
        return this.loadSettings.perform();
    }

    @action selectEngine(engine) {
        this.allocationEngine = engine.id;
    }

    /** HH:MM from a time input; an emptied input keeps the stored value. */
    @action setTime(field, event) {
        const value = event?.target?.value;
        if (typeof value === 'string' && /^\d{2}:\d{2}$/.test(value)) {
            this[field] = value;
        }
    }

    @action selectDepot(place) {
        this.depotPlace = place ?? null;
        this.depotPlaceUuid = place?.uuid ?? place?.id ?? null;
    }

    @action clearDepot() {
        this.depotPlace = null;
        this.depotPlaceUuid = null;
    }
}
