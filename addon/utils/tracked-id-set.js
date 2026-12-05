import { tracked } from '@glimmer/tracking';

class Cell {
    @tracked value = false;
}

/**
 * A Set of ids where each id is tracked on its own (review fix 7.1): a card that renders `set.has(id)` re-renders
 * only when that id changes, so ticking one order out of 500 updates one card instead of the whole list. `size`
 * and iteration are tracked through a version counter.
 */
export default class TrackedIdSet {
    @tracked _version = 0;
    _cells = new Map();
    _ids = new Set();

    constructor(ids = []) {
        for (const id of ids) this.add(id);
    }

    _cell(id) {
        let cell = this._cells.get(id);
        if (!cell) {
            cell = new Cell();
            this._cells.set(id, cell);
        }
        return cell;
    }

    has(id) {
        return this._cell(id).value;
    }

    add(id) {
        if (id === undefined || id === null || this._ids.has(id)) return this;
        this._ids.add(id);
        this._cell(id).value = true;
        this._version++;
        return this;
    }

    delete(id) {
        if (!this._ids.has(id)) return false;
        this._ids.delete(id);
        this._cell(id).value = false;
        this._version++;
        return true;
    }

    toggle(id) {
        return this.has(id) ? (this.delete(id), false) : (this.add(id), true);
    }

    clear() {
        if (!this._ids.size) return;
        for (const id of this._ids) this._cell(id).value = false;
        this._ids.clear();
        this._version++;
    }

    get size() {
        // reading _version makes size follow adds/deletes
        return this._version >= 0 ? this._ids.size : 0;
    }

    toArray() {
        return this._version >= 0 ? [...this._ids] : [];
    }

    [Symbol.iterator]() {
        return this.toArray()[Symbol.iterator]();
    }
}
