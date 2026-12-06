import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { guidFor } from '@ember/object/internals';

/**
 * Choice cell (combo.png): plain text until the row is hovered or active, then a border and caret.
 * @options [{ value, label, sub?, pin?, color?, group? }]; @searchable adds a search box (long lists);
 * @footer { label, onClick } adds a last row such as "เพิ่มจุดส่งใหม่…".
 * Keys: ↑/↓ move, Enter picks, Tab picks and moves on (@onTab), Esc closes.
 */
export default class OrderItemGridComboComponent extends Component {
    @tracked open = false;
    @tracked query = '';
    @tracked active = 0;
    id = guidFor(this);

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

    @action close() {
        this.open = false;
        this.query = '';
    }

    @action pick(option) {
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
            this.close();
        }
    }

    @action onFocusOut(event) {
        const root = event.currentTarget;
        if (event.relatedTarget && root.contains(event.relatedTarget)) return;
        this.close();
    }

    /** clicking an option must not blur the cell before the click lands */
    @action keepFocus(event) {
        event.preventDefault();
    }

    @action footerClick(footer) {
        this.close();
        footer.onClick?.();
    }

    @action focusSearch(element) {
        element.focus();
    }
}
