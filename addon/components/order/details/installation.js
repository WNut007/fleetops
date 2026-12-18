import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { task } from 'ember-concurrency';
import { PHOTO_STAGES, StopInstallation } from '../../../utils/order-installations';

const API = { namespace: 'int/v1' };
const STEPS = ['arrived', 'delivered', 'installing', 'installed'];
const TONES = { pending: 'pending', accepted: 'complete', accepted_with_notes: 'complete', failed: 'danger' };

export default class OrderDetailsInstallationComponent extends Component {
    @service fetch;
    @service notifications;
    @service intl;
    @tracked jobs = [];
    @tracked failed = false;
    @tracked editing = null;
    @tracked draft = null;
    @tracked photos = [];
    @tracked photoIndex = 0;
    dialog = null;

    constructor() {
        super(...arguments);
        this.load.perform();
    }

    get cards() {
        return this.jobs.map((job) => ({
            job,
            tone: TONES[job.status] ?? 'progress',
            isEditing: this.editing === job.uuid,
            canEdit: job.editable,
            items: job.items
                .filter((item) => item.name)
                .map((item) => (item.qty > 1 ? `${item.name} × ${item.qty}` : item.name))
                .join(', '),
            steps: this.stepsOf(job),
            stages: PHOTO_STAGES.map((key) => ({ key, photos: job.photos.filter((photo) => photo.stage === key) })).filter((stage) => stage.photos.length),
        }));
    }

    /** the usual steps, then how the job ended; a failed job shows only the steps it took */
    stepsOf(job) {
        const times = Object.fromEntries(job.timeline.map((entry) => [entry.code, entry.at]));
        const end = ['accepted_with_notes', 'failed'].includes(job.status) ? job.status : 'accepted';
        return [...STEPS, end].map((code) => ({ code, at: times[code] ?? null })).filter((step) => step.at || job.status !== 'failed');
    }

    get photo() {
        return this.photos[this.photoIndex] ?? null;
    }

    get photoPosition() {
        return `${this.photoIndex + 1}/${this.photos.length}`;
    }

    get photoMapUrl() {
        return `https://www.google.com/maps?q=${this.photo.latitude},${this.photo.longitude}`;
    }

    @action reload() {
        // a refresh from the driver's side must not take away what the office is typing
        if (!this.editing) this.load.perform();
    }

    @action edit(job) {
        const draft = new StopInstallation();
        draft.job_type = job.job_type;
        draft.scheduled_at = job.scheduled_at ? new Date(job.scheduled_at) : null;
        draft.contractor = job.contractor_vendor_uuid ? { id: job.contractor_vendor_uuid, name: job.contractor_name } : null;
        draft.crew = job.crew;
        draft.notes = job.notes ?? '';
        this.draft = draft;
        this.editing = job.uuid;
    }

    @action cancelEdit() {
        this.editing = null;
        this.draft = null;
    }

    @action registerDialog(element) {
        this.dialog = element;
    }

    @action openPhoto(job, photo) {
        this.photos = PHOTO_STAGES.flatMap((stage) => job.photos.filter((other) => other.stage === stage));
        this.photoIndex = this.photos.indexOf(photo);
        this.dialog.showModal();
    }

    @action stepPhoto(by) {
        this.photoIndex = (this.photoIndex + by + this.photos.length) % this.photos.length;
    }

    @action closePhoto() {
        this.dialog.close();
    }

    @action onLightboxClose() {
        this.photos = [];
    }

    @action onLightboxKey(event) {
        // Esc closes the photo only, not the order behind it
        event.stopPropagation();
        if (event.key === 'ArrowLeft') this.stepPhoto(-1);
        if (event.key === 'ArrowRight') this.stepPhoto(1);
    }

    @action onLightboxClick(event) {
        if (event.target === this.dialog) this.closePhoto();
    }

    @task({ restartable: true }) *load() {
        try {
            const { installations } = yield this.fetch.get(`orders/${this.args.resource.id}/installations`, {}, API);
            this.jobs = installations ?? [];
            this.failed = false;
        } catch {
            this.failed = true;
        }
    }

    @task({ drop: true }) *save(job) {
        const { job_type, scheduled_at, contractor, crew, notes } = this.draft;
        try {
            const { installation } = yield this.fetch.put(
                `installation-jobs/${job.uuid}`,
                { job_type, scheduled_at: scheduled_at ? new Date(scheduled_at).toISOString() : null, contractor_vendor_uuid: contractor?.id ?? null, notes: notes || null, crew },
                API
            );
            this.jobs = this.jobs.map((other) => (other.uuid === installation.uuid ? installation : other));
            this.cancelEdit();
            this.notifications.success(this.intl.t('installation.saved'));
        } catch (error) {
            this.notifications.serverError(error);
        }
    }
}
