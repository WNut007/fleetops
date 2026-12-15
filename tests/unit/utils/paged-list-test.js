import PagedList from '@fleetbase/fleetops-engine/utils/paged-list';
import { module, test } from 'qunit';
import { settled } from '@ember/test-helpers';

const page = (rows, meta) => Object.assign([...rows], { meta });

module('Unit | Utility | paged-list', function () {
    test('it asks for one page at a time and keeps the paging meta', async function (assert) {
        const asked = [];
        const list = new PagedList(async (params) => {
            asked.push(params);
            return page([`row-${params.page}`], { total: 61, last_page: 3 });
        });

        await list.load();
        await list.load(2);

        assert.deepEqual(asked, [
            { limit: 30, page: 1 },
            { limit: 30, page: 2 },
        ]);
        assert.deepEqual(list.rows, ['row-2']);
        assert.strictEqual(list.meta.total, 61);
        assert.false(list.isLoading);
    });

    test('a search goes to the server and starts at page 1', async function (assert) {
        const asked = [];
        const list = new PagedList(async (params) => {
            asked.push(params);
            return page([], { total: 0, last_page: 1 });
        });

        await list.load(3);
        list.search('  som ');
        list.search('somchai ');
        await settled();

        assert.deepEqual(asked.at(-1), { limit: 30, page: 1, query: 'somchai' });
        assert.strictEqual(asked.length, 2, 'typing sends one request');
    });

    test('an older answer that arrives late is dropped', async function (assert) {
        const answers = [];
        const list = new PagedList(() => new Promise((resolve) => answers.push(resolve)));

        const first = list.load(1);
        const second = list.load(2);
        answers[1](page(['new'], { total: 2 }));
        await second;
        answers[0](page(['old'], { total: 2 }));
        await first;

        assert.deepEqual(list.rows, ['new']);
    });

    test('adding and removing a row moves the total; an emptied page steps back', async function (assert) {
        const list = new PagedList(async ({ page: number }) => page([`row-${number}`], { total: 31, last_page: 2 }));
        await list.load(2);

        list.add('extra');
        assert.strictEqual(list.meta.total, 32);

        list.remove('extra');
        list.remove('row-2');
        await settled();
        assert.strictEqual(list.page, 1);
    });

    test('a failed page reports the error and stops loading', async function (assert) {
        const errors = [];
        const list = new PagedList(() => Promise.reject(new Error('down')), { onError: (error) => errors.push(error.message) });
        await list.load();

        assert.deepEqual(errors, ['down']);
        assert.false(list.isLoading);
    });
});
