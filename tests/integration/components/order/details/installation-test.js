import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { click, render } from '@ember/test-helpers';
import { hbs } from 'ember-cli-htmlbars';
import Service from '@ember/service';

const JOB = {
    id: 'installation_1',
    uuid: 'job-1',
    stop_name: 'Condo A',
    status: 'installing',
    job_type: 'install',
    scheduled_at: '2026-12-24T02:00:00Z',
    contractor_name: 'QA Installers',
    contractor_vendor_uuid: 'vendor-1',
    editable: false,
    items: [{ name: 'TV', qty: 2 }],
    crew: [
        { uuid: 'c1', name: 'Somchai', role: 'lead', present: true },
        { uuid: 'c2', name: 'Anan', role: 'helper', present: false },
    ],
    timeline: [{ code: 'arrived', at: '2026-12-24T02:00:00Z' }],
    photos: [
        { id: 'p1', stage: 'before', url: 'data:,', taken_at: '2026-12-24T02:05:00Z', latitude: 13.7, longitude: 100.5 },
        { id: 'p2', stage: 'after', url: 'data:,', taken_at: '2026-12-24T03:05:00Z' },
    ],
};

module('Integration | Component | order/details/installation', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        const context = this;
        this.requests = [];
        this.jobs = [JOB];
        this.owner.register(
            'service:fetch',
            class extends Service {
                get(path) {
                    if (context.fails) return Promise.reject(new Error('offline'));
                    return Promise.resolve(path.startsWith('orders/') ? { installations: context.jobs } : { personnels: [] });
                }
                put(path, data) {
                    context.requests.push([path, data]);
                    return Promise.resolve({ installation: { ...context.jobs[0], crew: data.crew } });
                }
            }
        );
        this.owner.register(
            'service:abilities',
            class extends Service {
                can() {
                    return true;
                }
                cannot() {
                    return false;
                }
            }
        );
        this.order = { id: 'order-1' };
    });

    test('a card shows who came, the photos by stage, and opens one with its place', async function (assert) {
        await render(hbs`<Order::Details::Installation @resource={{this.order}} />`);

        assert.dom('[data-test-installation-card]').exists({ count: 1 }).includesText('Condo A').includesText('TV × 2');
        assert.dom('[data-test-installation-member].is-on').exists({ count: 1 }).includesText('Somchai');
        assert.dom('[data-test-installation-edit]').doesNotExist('the work has started');

        await click('[data-test-installation-photo]');
        assert.dom('dialog[open]').includesText('1/2').includesText('13.7, 100.5');
    });

    test('the office can change the crew before the work starts', async function (assert) {
        this.jobs = [{ ...JOB, status: 'pending', editable: true }];
        await render(hbs`<Order::Details::Installation @resource={{this.order}} />`);
        await click('[data-test-installation-edit]');
        await click('[data-test-crew-row] .btn-danger');
        await click('[data-test-installation-save]');

        assert.strictEqual(this.requests[0][0], 'installation-jobs/job-1');
        assert.deepEqual(
            this.requests[0][1].crew.map((member) => member.uuid),
            ['c2']
        );
        assert.dom('[data-test-installation-member]').exists({ count: 1 });
    });

    test('a failed load says so', async function (assert) {
        this.fails = true;
        await render(hbs`<Order::Details::Installation @resource={{this.order}} />`);

        assert.dom('.sc-install-empty button').exists();
    });
});
