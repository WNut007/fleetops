import Component from '@glimmer/component';
import relationValue from '../../utils/relation-value';

export default class VehiclePanelHeaderComponent extends Component {
    get driverName() {
        const driver = relationValue(this.args.resource, 'driver');

        return driver?.name || this.args.resource?.driver_name;
    }

    get makeModel() {
        const r = this.args.resource ?? {};
        return [r.make, r.model, r.year].filter(Boolean).join(' ') || null;
    }
}
