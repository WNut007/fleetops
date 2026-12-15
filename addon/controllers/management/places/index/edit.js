import Controller from '@ember/controller';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { task } from 'ember-concurrency';

export default class ManagementPlacesIndexEditController extends Controller {
    @service hostRouter;
    @service intl;
    @service notifications;
    @service modalsManager;
    @service events;
    @service placeActions;
    @tracked overlay;
    @tracked actionButtons = [
        {
            icon: 'eye',
            fn: this.view,
        },
    ];

    /** "แก้ไขสถานที่: {name}", the same title as the drawer (round 2 §F.26: no "THAILAND") */
    get headerTitle() {
        return this.intl.t('place.address-form.edit-title', { name: this.placeActions.titleOf(this.model) });
    }

    @task *save(place) {
        if (!this.placeActions.validate(place)) return;

        try {
            yield place.save();
            this.events.trackResourceUpdated(place);
            this.overlay?.close();

            yield this.hostRouter.transitionTo('console.fleet-ops.management.places.index.details', place);
            this.notifications.success(
                this.intl.t('common.resource-updated-success', {
                    resource: this.intl.t('resource.place'),
                    resourceName: this.placeActions.titleOf(place),
                })
            );
        } catch (err) {
            this.notifications.serverError(err);
        }
    }

    @action cancel() {
        if (this.model.hasDirtyAttributes) {
            return this.#confirmContinueWithUnsavedChanges(this.model);
        }

        return this.hostRouter.transitionTo('console.fleet-ops.management.places.index');
    }

    @action view() {
        if (this.model.hasDirtyAttributes) {
            return this.#confirmContinueWithUnsavedChanges(this.model);
        }

        return this.hostRouter.transitionTo('console.fleet-ops.management.places.index.details', this.model);
    }

    #confirmContinueWithUnsavedChanges(place, options = {}) {
        return this.modalsManager.confirm({
            title: this.intl.t('common.continue-without-saving'),
            body: this.intl.t('common.continue-without-saving-prompt', { resource: this.intl.t('resource.place') }),
            acceptButtonText: this.intl.t('common.continue'),
            confirm: async () => {
                place.rollbackAttributes();
                await this.hostRouter.transitionTo('console.fleet-ops.management.places.index.details', place);
            },
            ...options,
        });
    }
}
