import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';

/**
 * Modals::OrderEvent — "กำหนดเวลาให้ <order>" (Scheduler).
 *
 * 9b-2 (docs/cc-9b-layout-c.md "Scheduler modal"): the date/time field above the order summary, the destructive
 * "ยกเลิกกำหนดเวลา" as a red ghost button at the footer left, and it asks before removing the schedule (inline
 * confirm, so the modal itself stays open). Footer right: ยกเลิก + บันทึก.
 */
export default class ModalsOrderEventComponent extends Component {
    @tracked confirmingUnschedule = false;
    @tracked isUnscheduling = false;

    get order() {
        return this.args.options?.order;
    }

    @action askUnschedule() {
        this.confirmingUnschedule = true;
    }

    @action keepSchedule() {
        this.confirmingUnschedule = false;
    }

    @action async unschedule(close) {
        const run = this.args.options?.unschedule;
        if (typeof run !== 'function') return;
        this.isUnscheduling = true;
        try {
            await run();
            this.confirmingUnschedule = false;
            if (typeof close === 'function') close();
        } finally {
            this.isUnscheduling = false;
        }
    }
}
