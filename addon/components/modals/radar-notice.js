import Component from '@glimmer/component';
import { action, set } from '@ember/object';

export default class ModalsRadarNoticeComponent extends Component {
    /** Thai date-time field (cc-review-1 audit); due_at keeps the datetime-local shape */
    @action setDue(value, dateTime) {
        set(this.args.options.notice, 'due_at', dateTime ? dateTime.replace(' ', 'T') : null);
    }

    @action setSeverity(event) {
        this.args.options.notice.severity = event.target.value;
    }
}
