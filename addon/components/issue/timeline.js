import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { debug } from '@ember/debug';
import { task } from 'ember-concurrency';

export default class IssueTimelineComponent extends Component {
    @service fetch;
    @service notifications;
    @service intl;

    @tracked events = [];

    constructor() {
        super(...arguments);
        this.loadTimeline.perform();
    }

    get issueId() {
        return this.args.resource?.id || this.args.resource?.uuid || this.args.resource?.public_id;
    }

    get hasEvents() {
        return this.events.length > 0;
    }

    @task *loadTimeline() {
        if (!this.issueId) {
            this.events = [];
            return;
        }

        try {
            const response = yield this.fetch.get(`issues/${this.issueId}/timeline`, {}, { namespace: 'int/v1' });
            this.events = response.events ?? response.timeline ?? [];
        } catch (err) {
            debug('Failed to load issue timeline: ' + err.message);
            this.notifications.serverError(err);
        }
    }

    /** server labels are English: known event types use the translation, others keep the server label */
    eventLabel = (event) => {
        const key = `fleetops-ui.components.issue.timeline.event.${event?.type}`;
        return event?.type && this.intl.exists(key) ? this.intl.t(key) : event?.label;
    };

    @action reload() {
        this.loadTimeline.perform();
    }
}
