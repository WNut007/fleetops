import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';

export default class RadarViewBarComponent extends Component {
    @service intl;
    @tracked isOpen = false;

    get tabs() {
        const stats = this.args.stats ?? {};

        return [
            { key: 'open', label: this.intl.t('radar.tabs.open'), count: stats.open ?? 0, hasCount: true },
            { key: 'snoozed', label: this.intl.t('radar.tabs.snoozed'), count: stats.snoozed ?? 0, hasCount: true },
            { key: 'resolved', label: this.intl.t('radar.tabs.resolved'), count: null, hasCount: false },
        ];
    }

    get currentLabel() {
        return this.args.activeView?.label ?? this.intl.t('radar.saved-views.all');
    }

    @action toggle() {
        this.isOpen = !this.isOpen;
    }

    @action apply(view) {
        this.isOpen = false;
        this.args.onApplyView?.(view);
    }

    @action remove(view) {
        this.args.onDeleteView?.(view);
    }

    @action save() {
        this.isOpen = false;
        this.args.onSaveView?.();
    }

    /** Close when focus leaves the trigger + menu. */
    @action onFocusOut(event) {
        if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget)) return;
        if (event.relatedTarget) this.isOpen = false;
    }

    @action onKeyDown(event) {
        if (event.key === 'Escape' && this.isOpen) {
            event.stopPropagation();
            this.isOpen = false;
        }
    }
}
