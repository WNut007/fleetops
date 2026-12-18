import Component from '@glimmer/component';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { JOB_TYPES } from '../../utils/order-installations';

/** @arg {StopInstallation} job  edited in place */
export default class InstallationFieldsComponent extends Component {
    @service intl;

    get jobTypes() {
        return JOB_TYPES.map((value) => ({ value, label: this.intl.t(`installation.types.${value}`) }));
    }

    @action set(field, value) {
        this.args.job[field] = value ?? null;
    }
}
