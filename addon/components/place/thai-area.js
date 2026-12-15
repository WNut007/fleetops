import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { guidFor } from '@ember/object/internals';
import { inject as service } from '@ember/service';
import { isBangkok, bareName } from '../../services/thai-address';
import { KINDS, fill, fillFromPostcode, isPostcodeValid, plainValues, suggestions } from '../../utils/thai-address-entry';

/** Box -> column of `places` (existing columns: อำเภอ is kept in city, ตำบล in neighborhood). */
const COLUMNS = { province: 'province', post: 'postal_code', district: 'city', sub: 'neighborhood' };

/**
 * จังหวัด · รหัสไปรษณีย์ · อำเภอ / เขต · ตำบล / แขวง as ShipCode QMS has them: four text boxes, each with a list, that
 * fill each other in. ↓ opens the list, ↑ / ↓ move, Enter or Tab pick, Esc closes. Free text is kept as typed.
 *
 * @resource the place; @disabled; @onFill(row) after a choice that names one ตำบล (its row has lat / lng)
 */
export default class PlaceThaiAreaComponent extends Component {
    @service thaiAddress;
    @service intl;
    @tracked openKind = null;
    @tracked items = [];
    @tracked selected = -1;
    @tracked postLeft = false;
    boxes = KINDS.map((kind) => ({ kind, id: `${guidFor(this)}-${kind}`, listId: `${guidFor(this)}-${kind}-list` }));

    constructor() {
        super(...arguments);
        this.thaiAddress.load();
    }

    get values() {
        const resource = this.args.resource;
        return Object.fromEntries(KINDS.map((kind) => [kind, resource?.[COLUMNS[kind]] ?? '']));
    }

    get labels() {
        const province = bareName(this.args.resource?.province);
        const bangkok = isBangkok(province);
        const of = (both, bkk, other) => this.intl.t(`place.address-form.${!province ? both : bangkok ? bkk : other}`);
        return {
            province: this.intl.t('place.address-form.province'),
            post: this.intl.t('place.fields.postal-code'),
            district: of('amphoe', 'khet', 'amphoe-only'),
            sub: of('tambon', 'khwaeng', 'tambon-only'),
        };
    }

    get postcodeError() {
        return this.postLeft && !isPostcodeValid(this.values.post);
    }

    #write(values) {
        const changes = {};
        for (const kind of KINDS) {
            const column = COLUMNS[kind];
            const next = values[kind] || null;
            if ((this.args.resource[column] || null) !== next) changes[column] = next;
        }
        this.args.resource.setProperties(changes);
    }

    #close() {
        this.openKind = null;
        this.items = [];
        this.selected = -1;
    }

    #open(kind) {
        const text = this.values[kind];
        this.items = kind === 'post' && !String(text).replace(/\D/g, '') ? [] : suggestions(this.thaiAddress.entryRows, kind, text, this.values);
        this.selected = this.items.length ? 0 : -1;
        this.openKind = this.items.length ? kind : null;
    }

    /** After a fill: report the one ตำบล it names, then go to the first empty box in keying order. */
    #filled(values) {
        this.#write(values);
        const v = plainValues(values);
        const row = this.thaiAddress.entryRows.find((r) => r.p === v.province && r.d === v.district && r.s === v.sub && r.z === v.post);
        if (row && typeof this.args.onFill === 'function') this.args.onFill(row);
        const next = this.boxes.find(({ kind }) => !values[kind]);
        if (next) document.getElementById(next.id)?.focus();
    }

    @action pick(kind, index) {
        const item = this.items[index];
        this.#close();
        if (item) this.#filled(fill(this.thaiAddress.entryRows, this.values, item.row, kind));
    }

    /** mousedown, so the box keeps its focus until the row is chosen */
    @action pickWithMouse(kind, index, event) {
        event.preventDefault();
        this.pick(kind, index);
    }

    @action onInput(kind, event) {
        let value = event.target.value;
        if (kind === 'post') {
            value = value.replace(/\D/g, '').slice(0, 5);
            event.target.value = value;
            this.postLeft = false;
        }
        this.args.resource.setProperties({ [COLUMNS[kind]]: value || null });
        if (kind === 'post' && value.length === 5) {
            const result = fillFromPostcode(this.thaiAddress.entryRows, this.values, value);
            if (result?.done) {
                this.#close();
                return this.#filled(result.values);
            }
            if (result) this.#write(result.values);
        }
        this.#open(kind);
    }

    @action onFocus(kind) {
        if (kind !== 'post' || this.values.post) this.#open(kind);
    }

    @action onBlur(kind) {
        if (kind === 'post') this.postLeft = true;
        if (this.openKind === kind) this.#close();
    }

    @action onKeydown(kind, event) {
        if (this.openKind !== kind) {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                this.#open(kind);
            }
            return;
        }
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            this.selected = Math.min(this.items.length - 1, this.selected + 1);
        } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            this.selected = Math.max(0, this.selected - 1);
        } else if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey && event.target.value.trim())) {
            event.preventDefault();
            this.pick(kind, this.selected);
        } else if (event.key === 'Escape') {
            event.stopPropagation(); // closes the list, not the drawer around it
            this.#close();
        }
    }
}
