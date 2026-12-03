import WidgetOverviewBaseComponent from './base';
import { typeKey } from './exception-types';

/** Issue status → the four status colours (pending orange, in progress blue, complete green, closed grey). */
const STATUS_TONE = {
    pending: 'pending',
    backlogged: 'pending',
    'requires-update': 'pending',
    'in-progress': 'progress',
    'in-review': 'progress',
    resolved: 'complete',
    closed: 'closed',
    canceled: 'closed',
};

/** The latest exceptions (Issues module) with their order and route when the issue is linked to one. */
export default class WidgetOverviewRecentExceptionsComponent extends WidgetOverviewBaseComponent {
    static widgetId = 'fleet-ops-overview-recent-exceptions-widget';

    label(prefix, value) {
        const key = `widget.overview.${prefix}.${typeKey(value)}`;
        return this.intl.exists(key) ? this.intl.t(key) : String(value ?? '').replace(/[_-]+/g, ' ');
    }

    get rows() {
        return (this.data?.recent_exceptions ?? []).map((row) => ({
            ...row,
            typeLabel: this.label('issue-type', row.type),
            statusLabel: this.label('issue-status', row.status),
            tone: STATUS_TONE[typeKey(row.status)] ?? 'closed',
            when: this.formatDateTime(row.created_at),
        }));
    }
}
