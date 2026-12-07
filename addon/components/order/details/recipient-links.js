import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { task } from 'ember-concurrency-decorators';

const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * ShipCode (mobile request 9): per stop with a recipient, the tracking link (copy), its SMS status
 * and "Resend SMS", and the stop's recipient chat, read-only (the driver answers from the app).
 */
export default class OrderDetailsRecipientLinksComponent extends Component {
    @service fetch;
    @service intl;
    @service notifications;
    @tracked stops = [];
    @tracked reason = null;
    @tracked failed = false;
    @tracked openRoom = null;
    @tracked messages = [];

    constructor(owner, { resource }) {
        super(...arguments);
        this.load.perform(resource);
    }

    get isThai() {
        return String(this.intl.primaryLocale ?? '').startsWith('th');
    }

    /** "7 ธ.ค. 2026 14:05" (24 h, Christian year) in the browser's time zone. */
    formatTime(value) {
        if (!value) return '';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return '';
        const month = (this.isThai ? TH_MONTHS : EN_MONTHS)[date.getMonth()];
        const pad = (n) => String(n).padStart(2, '0');
        return `${date.getDate()} ${month} ${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    smsLine(stop) {
        const t = (key, at) => this.intl.t(`fleetops-ui.components.order.details.recipient-links.${key}`, { at: this.formatTime(at) });
        if (!stop.has_phone) return t('sms-no-phone');
        if (!stop.sms) return t('sms-none');
        return t(`sms-${stop.sms.status}`, stop.sms.at);
    }

    decorate(stops = []) {
        return stops.map((stop) => ({
            ...stop,
            smsText: this.smsLine(stop),
            expiresText: stop.link_expires_at ? this.formatTime(stop.link_expires_at) : null,
        }));
    }

    @task *load(order) {
        if (!order?.id) {
            this.stops = [];
            return;
        }
        try {
            const response = yield this.fetch.get(`orders/${order.id}/recipient-links`);
            this.stops = this.decorate(response?.stops ?? []);
            this.reason = response?.reason ?? null;
            this.failed = false;
        } catch (error) {
            this.stops = [];
            this.failed = true;
        }
    }

    @task *resend(stop) {
        try {
            const response = yield this.fetch.post(`orders/${this.args.resource.id}/recipient-links/${stop.stop_id}/sms`);
            this.stops = this.decorate(this.stops.map((item) => (item.stop_id === stop.stop_id ? response.stop : item)));
            this.notifications.success(this.intl.t('fleetops-ui.components.order.details.recipient-links.resent'));
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @task *loadMessages(stop) {
        const messages = yield this.fetch.get(`orders/${this.args.resource.id}/recipient-rooms/${stop.room_id}/messages`);
        this.messages = (messages ?? []).map((message) => ({ ...message, timeText: this.formatTime(message.created_at) }));
    }

    @action copy(stop) {
        const done = () => this.notifications.success(this.intl.t('fleetops-ui.components.order.details.recipient-links.copied'));
        if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(stop.link).then(done, () => this.copyFallback(stop.link, done));
        } else {
            this.copyFallback(stop.link, done);
        }
    }

    copyFallback(text, done) {
        const input = document.createElement('textarea');
        input.value = text;
        input.setAttribute('readonly', '');
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        input.select();
        try {
            document.execCommand('copy');
            done();
        } finally {
            document.body.removeChild(input);
        }
    }

    @action toggleChat(stop) {
        if (this.openRoom === stop.room_id) {
            this.openRoom = null;
            this.messages = [];
            return;
        }
        this.openRoom = stop.room_id;
        this.messages = [];
        this.loadMessages.perform(stop);
    }

    @action reload() {
        this.load.perform(this.args.resource);
    }
}
