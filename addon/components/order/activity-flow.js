import Component from '@glimmer/component';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { task } from 'ember-concurrency';
import orderFlowProgress from '../../utils/order-flow-progress';
import { activityLabel } from '../../helpers/activity-label';
import formatTableDate from '@fleetbase/ember-ui/utils/format-table-date';

const pad = (value) => String(value).padStart(2, '0');

/**
 * Order::ActivityFlow — the order's progress through its order config flow (order drawer → กิจกรรม).
 * @resource: the order (its order_config is loaded when missing). Without a flow it renders its block
 * (the caller passes the plain timeline).
 */
export default class OrderActivityFlowComponent extends Component {
    @service intl;

    get isEnded() {
        const status = String(this.args.resource?.status ?? '').toLowerCase();
        return ['completed', 'canceled', 'cancelled'].includes(status);
    }

    get columns() {
        const order = this.args.resource;
        const statuses = this.args.activity ?? order?.tracking_statuses ?? [];
        const list = typeof statuses.toArray === 'function' ? statuses.toArray() : [...statuses];
        return orderFlowProgress(order?.order_config?.flow, list, { ended: this.isEnded }).map((column) => ({
            ...column,
            steps: column.steps.map((step) => this.decorate(step)),
        }));
    }

    decorate(step) {
        const label = activityLabel(this.intl, 'status', { code: step.code, status: step.status }) || step.code;
        const t = (key) => this.intl.t(`fleetops-ui.components.order.activity-flow.${key}`);
        let hint = '';
        if (step.state === 'done' && step.at) {
            const date = new Date(step.at);
            hint = Number.isNaN(date.getTime()) ? '' : `${pad(date.getHours())}:${pad(date.getMinutes())}`;
        } else if (step.state === 'current') {
            hint = t('in-progress');
        } else if (step.state === 'pending' && step.requirePod) {
            hint = t('needs-pod');
        } else if (step.state === 'pending' && step.isEnd && !step.complete && step.alternatives) {
            hint = t('if-problem');
        } else if (step.state === 'skipped') {
            hint = t('not-taken');
        }
        const details = activityLabel(this.intl, 'details', { code: step.code, details: step.details });
        const when = step.at ? formatTableDate(step.at, this.intl.primaryLocale) : null;
        return {
            ...step,
            label,
            hint,
            stateText: t(`state-${step.state}`),
            tooltip: [details, when].filter(Boolean).join(' · ') || null,
        };
    }

    @action load() {
        this.loadOrderConfig.perform();
    }

    @task *loadOrderConfig() {
        const order = this.args.resource;
        if (!order || order.order_config || !order.order_config_uuid || typeof order.loadOrderConfig !== 'function') return;
        try {
            yield order.loadOrderConfig();
        } catch {
            // no flow: the activity tab shows the plain timeline
        }
    }
}
