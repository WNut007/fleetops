import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { blur, fillIn, findAll, focus, render, triggerEvent, triggerKeyEvent } from '@ember/test-helpers';
import EmberObject from '@ember/object';
import { tracked } from '@glimmer/tracking';
import { setComponentTemplate } from '@ember/component';
import templateOnly from '@ember/component/template-only';
import { helper } from '@ember/component/helper';
import { hbs } from 'ember-cli-htmlbars';

const DATA = {
    provinces: [
        ['กรุงเทพมหานคร', 'Bangkok'],
        ['พระนครศรีอยุธยา', 'Phra Nakhon Si Ayutthaya'],
    ],
    districts: [
        ['ดอนเมือง', 'Don Mueang', 0, 'เขต'],
        ['หลักสี่', 'Lak Si', 0, 'เขต'],
        ['วังน้อย', 'Wang Noi', 1, 'อำเภอ'],
    ],
    rows: [
        ['10210', 'สีกัน', 'Si Kan', 0, 'แขวง', 13.91, 100.6],
        ['10210', 'ดอนเมือง', 'Don Mueang', 0, 'แขวง', 13.92, 100.59],
        ['10210', 'ทุ่งสองห้อง', 'Thung Song Hong', 1, 'แขวง', 13.88, 100.57],
        ['13170', 'ลำไทร', 'Lam Sai', 2, 'ตำบล', 14.2, 100.7],
    ],
};

/** like an ember-data place: the address columns are tracked */
class TestPlace extends EmberObject {
    @tracked name;
    @tracked country;
    @tracked postal_code;
    @tracked neighborhood;
    @tracked city;
    @tracked province;
    @tracked street1;
    @tracked street2;
    @tracked building;
}
const place = (attrs = {}) => TestPlace.create({ isNew: false, hasValidCoordinates: false, country: 'TH', ...attrs });

/** The address as in ShipCode QMS; UI only, existing columns. */
module('Integration | Component | place/form', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        this.owner.lookup('service:thai-address').setData(DATA);
        // custom fields, the coordinates map, phone and street lookup have their own tests; here only the address
        for (const name of ['custom-field/yield', 'model-coordinates-input', 'phone-input', 'autocomplete-input', 'avatar-picker']) {
            this.owner.register(`component:${name}`, setComponentTemplate(hbs``, templateOnly()));
        }
        this.owner.register(
            'helper:cannot-write',
            helper(() => false)
        );
    });

    const field = (kind) => `[data-test-place-field="${kind}"]`;
    const items = () => findAll('.sc-addr-ac-item').map((el) => el.textContent.trim());
    const area = (p) => [p.province, p.postal_code, p.city, p.neighborhood].map((value) => value ?? null);

    test('QMS order: address line, จังหวัด, รหัสไปรษณีย์, อำเภอ / เขต, ตำบล / แขวง', async function (assert) {
        this.set('place', place());
        await render(hbs`<Place::Form @resource={{this.place}} />`);
        assert.deepEqual(
            findAll('[data-test-place-field]').map((el) => el.dataset.testPlaceField),
            ['province', 'post', 'district', 'sub']
        );
        assert.dom('[data-test-place-area="th"]').includesText('Sub-district', 'both names until the จังหวัด is known');
    });

    test('a postcode with one ตำบล fills everything into the existing columns', async function (assert) {
        this.set('place', place());
        await render(hbs`<Place::Form @resource={{this.place}} />`);
        await fillIn(field('post'), '13170');
        assert.deepEqual(area(this.place), ['พระนครศรีอยุธยา', '13170', 'วังน้อย', 'ลำไทร']);
        assert.dom('.sc-addr-ac-list').doesNotExist();
        assert.dom(field('sub')).hasValue('ลำไทร');
        assert.dom('[data-test-place-area="th"]').includesText('District (amphoe)', 'label follows the จังหวัด');
    });

    test('a postcode with several districts fills the จังหวัด and keeps the list open; a choice fills the rest', async function (assert) {
        this.set('place', place());
        await render(hbs`<Place::Form @resource={{this.place}} />`);
        await fillIn(field('post'), '10210');
        assert.deepEqual(area(this.place), ['กรุงเทพมหานคร', '10210', null, null]);
        assert.strictEqual(items().length, 3);
        const choice = findAll('.sc-addr-ac-item').find((el) => el.textContent.includes('สีกัน'));
        await triggerEvent(choice, 'mousedown');
        assert.deepEqual(area(this.place), ['กรุงเทพมหานคร', '10210', 'ดอนเมือง', 'สีกัน']);
        assert.dom('[data-test-place-area="th"]').includesText('District (khet)');
    });

    test('keys: ↓ opens and moves, Enter picks and goes to the next empty box, Esc closes the list only', async function (assert) {
        this.set('place', place());
        this.set('escape', (event) => event.key === 'Escape' && assert.step('escape left the form'));
        await render(hbs`<div {{on "keydown" this.escape}}><Place::Form @resource={{this.place}} /></div>`);
        await focus(field('province'));
        assert.deepEqual(items(), ['กรุงเทพมหานครBangkok', 'พระนครศรีอยุธยาPhra Nakhon Si Ayutthaya']);
        await triggerKeyEvent(field('province'), 'keydown', 'Escape');
        assert.dom('.sc-addr-ac-list').doesNotExist();
        assert.verifySteps([], 'the drawer around it stays open');
        await triggerKeyEvent(field('province'), 'keydown', 'ArrowDown');
        await triggerKeyEvent(field('province'), 'keydown', 'ArrowDown');
        await triggerKeyEvent(field('province'), 'keydown', 'ArrowUp');
        await triggerKeyEvent(field('province'), 'keydown', 'Enter');
        assert.strictEqual(this.place.province, 'กรุงเทพมหานคร');
        assert.strictEqual(this.place.postal_code, '10210', 'the only postcode left');
        assert.dom(field('district')).isFocused();
    });

    test('free text is kept as typed; a short postcode says so when left', async function (assert) {
        this.set('place', place());
        await render(hbs`<Place::Form @resource={{this.place}} />`);
        await fillIn(field('sub'), 'ตำบลใหม่');
        assert.strictEqual(this.place.neighborhood, 'ตำบลใหม่');
        await fillIn(field('post'), '10a2');
        assert.strictEqual(this.place.postal_code, '102', 'digits only');
        assert.dom('[data-test-place-postcode-error]').doesNotExist('not while typing');
        await blur(field('post'));
        assert.dom('[data-test-place-postcode-error]').exists();
    });

    test('an existing place opens as saved, whatever the dataset says', async function (assert) {
        const saved = { neighborhood: 'แขวงลำไทร', city: 'วังน้อย', province: 'พระนครศรีอยุธยา', postal_code: '10210' };
        this.set('place', place(saved));
        await render(hbs`<Place::Form @resource={{this.place}} />`);
        assert.deepEqual(area(this.place), ['พระนครศรีอยุธยา', '10210', 'วังน้อย', 'แขวงลำไทร']);
        assert.dom(field('sub')).hasValue('แขวงลำไทร');
    });

    test('other countries: free-text City / State / Postcode, no cascade', async function (assert) {
        this.set('place', place({ country: 'US' }));
        await render(hbs`<Place::Form @resource={{this.place}} />`);
        assert.dom('[data-test-place-area="other"]').exists();
        assert.dom('[data-test-place-field]').doesNotExist();
        await fillIn('[data-test-place-city]', 'Springfield');
        assert.strictEqual(this.place.city, 'Springfield');
    });

    test('a new place starts in the company country', async function (assert) {
        this.owner.lookup('service:current-user').company = { country: 'TH' };
        this.set('place', TestPlace.create({ isNew: true }));
        await render(hbs`<Place::Form @resource={{this.place}} />`);
        assert.strictEqual(this.place.country, 'TH');
        assert.dom('[data-test-place-area="th"]').exists();
    });
});
