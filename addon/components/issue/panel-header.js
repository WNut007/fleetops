import { inject as service } from '@ember/service';
import Component from '@glimmer/component';
import { getFleetOpsOptionLabel } from '../../helpers/get-fleet-ops-option-label';
import issueDisplayId from '../../utils/issue-display-id';
import formatTableDate from '@fleetbase/ember-ui/utils/format-table-date';

export default class IssuePanelHeaderComponent extends Component {
    @service intl;
    get resource() {
        return this.args.resource;
    }

    get title() {
        return (
            this.resource?.title ||
            this.intl.t('fleetops-ui.js.components.issue.panel-header.issue-reported-on-value', { value: formatTableDate(this.resource?.created_at, this.intl.primaryLocale) ?? '—' })
        );
    }

    /** ISS-0003 when the issue has a number, else the interim ISS-<6 chars>; the raw id is the tooltip / copy value. */
    get displayId() {
        return issueDisplayId(this.resource?.public_id, this.resource);
    }

    get tags() {
        return Array.isArray(this.resource?.tags) ? this.resource.tags.filter(Boolean) : [];
    }

    get subtitle() {
        return [
            [this.resource?.type, 'issueTypes'],
            [this.resource?.category, 'issueCategories'],
        ]
            .filter(([value]) => Boolean(value))
            .map(([value, key]) => getFleetOpsOptionLabel(key, value, this.intl) || value.replace(/[-_]/g, ' '))
            .join(' / ');
    }
}
