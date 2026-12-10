import Component from '@glimmer/component';
import { inject as service } from '@ember/service';
import relativeAge from '../../utils/relative-age';

const KEY = 'fleetops-ui.components.map.marker-card.vehicle';

/** "5 นาทีที่แล้ว": the age of a driver's or vehicle's last position, in the words of the map's marker card. */
export default class CellLastSeenComponent extends Component {
    @service intl;

    get seenAt() {
        const { row } = this.args;
        return row?.last_seen_at ?? row?.updated_at ?? row?.updatedAt ?? null;
    }

    get age() {
        const age = relativeAge(this.seenAt);
        return age ? this.intl.t(`${KEY}.age-${age.unit}`, { count: age.count }) : null;
    }
}
