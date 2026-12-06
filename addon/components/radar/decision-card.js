import Component from '@glimmer/component';
import { inject as service } from '@ember/service';
import { actionLabel, decisionDescription, decisionTitle } from '../../utils/radar-text';

const CONFIRM_ICONS = {
    create_work_order: 'wrench',
    create_work_order_from_inspection: 'wrench',
    create_issue_from_inspection: 'warning-circle',
    match_vehicle: 'check',
};

export default class RadarDecisionCardComponent extends Component {
    @service intl;

    get severityStatus() {
        return { critical: 'error', warning: 'warning', info: 'info' }[this.args.decision?.severity] ?? 'gray';
    }

    /** "เตือน · ตรวจสภาพ" */
    get tag() {
        const { severity, category } = this.args.decision ?? {};
        const severityKey = `radar.notice.severities.${severity}`;
        const categoryKey = `radar.categories.${category}`;
        const severityText = this.intl.exists(severityKey) ? this.intl.t(severityKey) : severity;
        const categoryText = this.intl.exists(categoryKey) ? this.intl.t(categoryKey) : category;
        return [severityText, categoryText].filter(Boolean).join(' · ');
    }

    get title() {
        return decisionTitle(this.intl, this.args.decision);
    }

    get description() {
        return decisionDescription(this.intl, this.args.decision);
    }

    get confirmLabel() {
        return actionLabel(this.intl, this.args.decision?.confirm);
    }

    get confirmIcon() {
        return CONFIRM_ICONS[this.args.decision?.confirm?.action] ?? 'check';
    }

    get alternatives() {
        return (this.args.decision?.alternatives ?? []).map((call) => ({ call, text: actionLabel(this.intl, call) }));
    }
}
