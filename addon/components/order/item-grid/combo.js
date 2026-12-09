import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { guidFor } from '@ember/object/internals';
import { getOwner } from '@ember/application';
import { schedule } from '@ember/runloop';

/** The shared top layer: the dropdown wormhole (in the console and in tests), else the app root. */
export function floatLayer(owner) {
    const wormhole = document.getElementById('ember-basic-dropdown-wormhole');
    if (wormhole) return wormhole;
    const root = owner?.rootElement;
    return (typeof root === 'string' ? document.querySelector(root) : root) || document.body;
}

/**
 * Choice cell (combo.png): plain text until the row is hovered or active, then a border and caret.
 * @options [{ value, label, sub?, pin?, color?, group? }]; @searchable adds a search box (long lists);
 * @footer { label, onClick } adds a last row such as "เพิ่มจุดส่งใหม่…".
 * Keys: ↑/↓ move, Enter picks, Tab picks and moves on (@onTab), Esc closes.
 * The list renders in the shared top layer (floatLayer) with position: fixed (ig-float), so the grid's scroll frame
 * never clips it; it closes when its trigger scrolls out of view.
 */
export default class OrderItemGridComboComponent extends Component {
    @tracked open = false;
    @tracked query = '';
    @tracked active = 0;
    id = guidFor(this);
    root = null;
    pop = null;

    get layer() {
        return floatLayer(getOwner(this));
    }

    @action registerRoot(element) {
        this.root = element;
    }

    @action registerPop(element) {
        this.pop = element;
    }

    get selected() {
        return (this.args.options ?? []).find((option) => option.value === this.args.value) ?? null;
    }

    get filtered() {
        const q = this.query.trim().toLowerCase();
        const options = this.args.options ?? [];
        if (!q) return options;
        return options.filter((option) => `${option.label} ${option.sub ?? ''}`.toLowerCase().includes(q));
    }

    /** Options with a group heading in front of each new group. */
    get items() {
        let group = null;
        return this.filtered.map((option, index) => {
            const heading = option.group && option.group !== group ? option.group : null;
            group = option.group ?? group;
            return { option, index, heading, active: index === this.active, selected: option.value === this.args.value };
        });
    }

    @action toggle() {
        if (this.args.disabled) return;
        this.open ? this.close() : this.show();
    }

    @action show() {
        this.open = true;
        this.query = '';
        const index = this.filtered.findIndex((option) => option.value === this.args.value);
        this.active = index < 0 ? 0 : index;
    }

    /* writes only on a change: a focus move during another component's render must not touch state read there */
    @action close() {
        if (this.open) this.open = false;
        if (this.query) this.query = '';
        this.pop = null;
    }

    /** focus back on the trigger when it was in the list (which is about to go): keyboard flow stays in the cell */
    refocus() {
        const active = document.activeElement;
        if (this.pop && (!active || active === document.body || this.pop.contains(active))) this.root?.querySelector('.ig-combo-trigger')?.focus({ preventScroll: true });
    }

    @action pick(option) {
        this.refocus();
        this.close();
        this.args.onSelect?.(option.value, option);
    }

    @action onSearch(event) {
        this.query = event.target.value;
        this.active = 0;
    }

    @action onKeydown(event) {
        if (!this.open) {
            if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                this.show();
            }
            return;
        }
        const count = this.filtered.length;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            this.active = count ? (this.active + 1) % count : 0;
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            this.active = count ? (this.active - 1 + count) % count : 0;
        } else if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            const option = this.filtered[this.active];
            if (option) this.pick(option);
        } else if (event.key === 'Tab') {
            const option = this.filtered[this.active];
            if (option) this.pick(option);
            if (this.args.onTab) {
                event.preventDefault();
                this.args.onTab(event.shiftKey ? -1 : 1);
            }
        } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            this.refocus();
            this.close();
        }
    }

    /** focus leaving both the trigger and its list (which lives in the top layer) closes it */
    @action onFocusOut(event) {
        const next = event.relatedTarget;
        if (next && (this.root?.contains(next) || this.pop?.contains(next))) return;
        if (this.open) this.close();
    }

    /** clicking an option must not blur the cell before the click lands */
    @action keepFocus(event) {
        event.preventDefault();
    }

    /** a press on the list's padding or a heading keeps focus where it is (the search box keeps its own) */
    @action keepFocusUnlessInput(event) {
        if (!event.target.closest('input')) event.preventDefault();
    }

    @action footerClick(footer) {
        this.refocus();
        this.close();
        footer.onClick?.();
    }

    /* after render: moving focus inside a render would blur other cells while their state is being read */
    @action focusSearch(element) {
        schedule('afterRender', () => element.isConnected && element.focus({ preventScroll: true }));
    }
}
