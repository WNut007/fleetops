import Component from '@glimmer/component';
import { action } from '@ember/object';

/** Power-select afterOptions row: "+ เพิ่มลูกค้าใหม่…" (round 2 §E). */
export default class OrderCustomerAddOptionComponent extends Component {
    /** keep the list's search field from blurring first (it would close the list before the click lands) */
    @action keep(event) {
        event.preventDefault();
    }

    @action add() {
        const term = this.args.select?.searchText ?? '';
        this.args.select?.actions?.close();
        this.args.extra?.onAddCustomer?.(term);
    }
}
