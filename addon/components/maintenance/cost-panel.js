import Component from '@glimmer/component';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { isArray } from '@ember/array';
import numbersOnly from '@fleetbase/ember-core/utils/numbers-only';

/**
 * `Maintenance::CostPanel`
 *
 * Renders an invoice-style line items editor for a maintenance record.
 *
 * Line items are stored in the `line_items` JSON column on the maintenance
 * record (`@attr('raw')`). Mutations are purely in-memory — the array is
 * written back onto `@resource.line_items` and the parent form's normal
 * save flow persists everything together in a single request. This means
 * the component works correctly for both new (unsaved) and existing records.
 *
 * All monetary values (unit_cost, labor_cost, tax, parts_cost, total_cost)
 * are stored as **cents** (integers) on the backend via the Money::class cast
 * and surfaced as strings by `@attr('string')` on the Ember model. The
 * `numbersOnly()` utility strips any non-digit characters and `parseInt`
 * converts to a safe integer before arithmetic.
 *
 * The `MoneyInput` component handles the cents ↔ display conversion:
 *   - `@value` receives cents (e.g. 1000 = $10.00)
 *   - `@onChange` emits cents (e.g. 1000 = $10.00)
 *
 * Usage:
 *   <Maintenance::CostPanel @resource={{this.maintenance}} @disabled={{cannot-write this.maintenance}} />
 */
export default class MaintenanceCostPanelComponent extends Component {
    @service notifications;
    @service currentUser;
    @service intl;

    get columns() {
        const label = (key) => this.intl.t(`fleetops-ui.components.maintenance.cost-panel.${key}`);
        return [
            { key: 'description', label: label('description') },
            { key: 'quantity', label: label('qty'), align: 'right', width: '72px' },
            { key: 'unit_cost', label: label('unit-cost'), align: 'right', width: '130px' },
            { key: 'total', label: label('total'), align: 'right', width: '110px', sortValue: (item) => this.lineTotal(item) },
        ];
    }

    // ─── Helpers ─────────────────────────────────────────────────────────────

    /**
     * Safely parse a monetary string attribute (cents stored as string) to int.
     */
    @action _toCents(value) {
        if (value === null || value === undefined || value === '') return 0;
        const parsed = parseInt(numbersOnly(String(value)), 10);
        return isNaN(parsed) ? 0 : parsed;
    }

    // ─── Computed getters ─────────────────────────────────────────────────────

    get lineItems() {
        return isArray(this.args.resource?.line_items) ? this.args.resource.line_items : [];
    }

    get currency() {
        return this.args.resource?.currency || this.currentUser.company?.currency || this.currentUser.currency || 'USD';
    }

    get laborCost() {
        return this._toCents(this.args.resource?.labor_cost);
    }

    get tax() {
        return this._toCents(this.args.resource?.tax);
    }

    get partsCost() {
        return this.lineItems.reduce((sum, item) => {
            const qty = parseInt(item.quantity, 10) || 0;
            const cost = this._toCents(item.unit_cost);
            return sum + qty * cost;
        }, 0);
    }

    get totalCost() {
        return this.laborCost + this.partsCost + this.tax;
    }

    get isDisabled() {
        return this.args.disabled ?? false;
    }

    // ─── Line item helpers ────────────────────────────────────────────────────

    /**
     * Returns the line total for a single item (quantity × unit_cost).
     * Both values are in cents, so the result is also in cents.
     * Used in the template as (this.lineTotal item).
     */
    @action
    lineTotal(item) {
        const qty = parseInt(item?.quantity, 10) || 0;
        const cost = this._toCents(item?.unit_cost);
        return qty * cost;
    }

    /**
     * Write a new copy of the line items array back onto the resource so
     * Ember Data tracks the change and includes it in the next save().
     * parts_cost and total_cost follow at once, without a server round-trip.
     */
    @action
    commitItems(items) {
        this.args.resource.set('line_items', [...items]);
        this.args.resource.set('parts_cost', String(this.partsCost));
        this.args.resource.set('total_cost', String(this.totalCost));
    }

    @action
    addLineItem() {
        this.commitItems([...this.lineItems, { description: '', quantity: 1, unit_cost: 0, currency: this.currency }]);
    }

    #change(item, attrs) {
        this.commitItems(this.lineItems.map((row) => (row === item ? { ...row, ...attrs, currency: this.currency } : row)));
    }

    @action
    setField(item, key, event) {
        const { value } = event.target;
        if (key === 'quantity') {
            const quantity = parseInt(value, 10) || 1;
            event.target.value = quantity;
            return this.#change(item, { quantity });
        }
        this.#change(item, { [key]: value.trim() });
    }

    /** `cents` comes from MoneyInput's @onChange */
    @action
    setUnitCost(item, cents) {
        if (this._toCents(cents) !== this._toCents(item.unit_cost)) this.#change(item, { unit_cost: cents ?? 0 });
    }

    @action
    removeLineItem(item) {
        this.commitItems(this.lineItems.filter((row) => row !== item));
    }

    /** A row left without a description: dropped when nothing else was filled in, else the person is told. */
    @action
    closeLineItem(item) {
        if (!item || item.description?.trim()) return;
        if (this._toCents(item.unit_cost)) {
            this.notifications.warning(this.intl.t('fleetops-ui.js.components.maintenance.cost-panel.please-enter-a-description-for-the'));
        } else {
            this.removeLineItem(item);
        }
    }
}
