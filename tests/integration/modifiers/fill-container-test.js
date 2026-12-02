import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { render, waitUntil } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';

module('Integration | Modifier | fill-container', function (hooks) {
    setupRenderingTest(hooks);

    test('the map element follows its container when the container resizes', async function (assert) {
        const calls = [];
        this.onResize = (size) => calls.push(size);

        await render(hbs`
            <div data-test-parent style="width: 400px; height: 200px;">
                <div data-test-map {{fill-container this.onResize}}></div>
            </div>
        `);

        const parent = this.element.querySelector('[data-test-parent]');
        const map = this.element.querySelector('[data-test-map]');
        assert.strictEqual(map.style.width, '400px', 'sized to the container on insert');
        assert.strictEqual(map.style.height, '200px');
        assert.deepEqual(calls[0], { width: 400, height: 200 });

        // e.g. the dashboard grid settling wider, or the sidebar collapsing
        parent.style.width = '900px';
        await waitUntil(() => map.style.width === '900px', { timeout: 2000 });

        assert.strictEqual(map.style.width, '900px', 'grows with the container (no grey strip)');
        assert.deepEqual(calls[calls.length - 1], { width: 900, height: 200 }, 'onResize asks the map to re-measure');
    });

    test('an unchanged size does not call onResize again', async function (assert) {
        let count = 0;
        this.onResize = () => count++;

        await render(hbs`
            <div data-test-parent style="width: 300px; height: 100px;">
                <div {{fill-container this.onResize}}></div>
            </div>
        `);
        const parent = this.element.querySelector('[data-test-parent]');
        parent.style.color = 'red';
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

        assert.strictEqual(count, 1);
    });
});
