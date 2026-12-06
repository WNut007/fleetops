import Component from '@glimmer/component';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { itemTitle } from '../../utils/radar-text';
import { chipStatusFor, primaryActionFor, snoozePayloadFor } from '../../utils/radar';

export default class RadarItemRowComponent extends Component {
    @service intl;

    /** Title in the user's language when the rule has a translation (server English otherwise). */
    get title() {
        return itemTitle(this.intl, this.args.item);
    }

    get severityLabel() {
        const key = `radar.notice.severities.${this.args.item?.severity}`;
        return this.intl.exists(key) ? this.intl.t(key) : (this.args.item?.severity ?? '');
    }

    /** A resolve-type record action is the row's ✓ (แก้ไขแล้ว); then there is no separate acknowledge ✓. */
    get primaryIsResolve() {
        return ['resolve', 'resolve_issue', 'resolve_inspection'].includes(this.primaryAction?.key);
    }

    get chipStatus() {
        return chipStatusFor(this.args.item);
    }

    get primaryAction() {
        return primaryActionFor(this.args.item);
    }

    get isAcknowledged() {
        return this.args.item?.state?.status === 'acknowledged';
    }

    get isSnoozed() {
        return this.args.item?.state?.status === 'snoozed';
    }

    get isResolved() {
        return this.args.item?.state?.status === 'resolved';
    }

    /** Whether Shift was held on the click that is toggling the checkbox. */
    shiftHeld = false;

    @action noteShift(event) {
        this.shiftHeld = Boolean(event?.shiftKey);
    }

    @action toggleSelect(checked) {
        const range = this.shiftHeld;
        this.shiftHeld = false;

        return this.args.onSelect?.(this.args.item, { range, checked });
    }

    @action snooze(preset) {
        return this.args.onAct?.(this.args.item, 'snooze', { preset, ...snoozePayloadFor(preset) });
    }
}
