import { tracked } from '@glimmer/tracking';
import { isArray } from '@ember/array';
import { later, cancel } from '@ember/runloop';

export const PAGED_LIST_LIMIT = 30;
export const PAGED_LIST_SEARCH_DELAY = 300;

/**
 * One server page of a list: the rows, the API's paging meta for <Pagination>, and search on the server.
 *
 *   list = new PagedList((params) => this.store.query('driver', { fleet: this.fleet.id, ...params }));
 *   this.list.load();
 *
 * Only the newest request counts: an older answer that arrives late is dropped.
 */
export default class PagedList {
    @tracked rows = [];
    @tracked meta = null;
    @tracked page = 1;
    @tracked query = '';
    @tracked isLoading = false;

    #page = 1;
    #request = 0;
    #timer = null;

    constructor(fetchPage, { limit = PAGED_LIST_LIMIT, onLoaded, onError } = {}) {
        this.fetchPage = fetchPage;
        this.limit = limit;
        this.onLoaded = onLoaded;
        this.onError = onError;
    }

    /** Without a page: the current one, read from the plain copy so a component can load while it is being built. */
    load = async (page = this.#page) => {
        const request = ++this.#request;
        const params = { limit: this.limit, page };
        if (this.query) params.query = this.query;

        this.#page = page;
        this.page = page;
        this.isLoading = true;

        try {
            const result = await this.fetchPage(params);
            if (request !== this.#request) return;

            this.rows = typeof result?.toArray === 'function' ? result.toArray() : isArray(result) ? [...result] : [];
            this.meta = result?.meta ?? null;
            this.onLoaded?.(result);
        } catch (error) {
            if (request === this.#request) this.onError?.(error);
        } finally {
            if (request === this.#request) this.isLoading = false;
        }
    };

    /** Type-ahead: waits for a pause in typing, then loads the first page of the matches. */
    search = (value) => {
        this.query = (value ?? '').trim();
        cancel(this.#timer);
        this.#timer = later(() => this.load(1), PAGED_LIST_SEARCH_DELAY);
    };

    /** A row added here shows at once; the total follows. */
    add(row) {
        if (this.rows.includes(row)) return;
        this.rows = [...this.rows, row];
        this.#changeTotal(1);
    }

    remove(row) {
        if (!this.rows.includes(row)) return;
        this.rows = this.rows.filter((item) => item !== row);
        this.#changeTotal(-1);
        // the page is empty now: step back to the one before it
        if (this.rows.length === 0 && this.page > 1) this.load(this.page - 1);
    }

    destroy() {
        this.#request++;
        cancel(this.#timer);
    }

    #changeTotal(by) {
        if (this.meta) this.meta = { ...this.meta, total: Math.max(0, (Number(this.meta.total) || 0) + by) };
    }
}
