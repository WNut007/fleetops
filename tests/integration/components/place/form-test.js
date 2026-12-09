import { module, test } from 'qunit';
import { setupRenderingTest } from 'dummy/tests/helpers';
import { click, fillIn, findAll, render, settled } from '@ember/test-helpers';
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

/** Round 2 §F (addr.png): cascading Thai address in the place form; UI only, existing columns. */
module('Integration | Component | place/form', function (hooks) {
    setupRenderingTest(hooks);

    hooks.beforeEach(function () {
        this.owner.lookup('service:thai-address').setData(DATA);
        // custom fields, the coordinates map, phone and street lookup have their own tests; here only the area cascade
        for (const name of ['custom-field/yield', 'model-coordinates-input', 'phone-input', 'autocomplete-input', 'avatar-picker']) {
            this.owner.register(`component:${name}`, setComponentTemplate(hbs``, templateOnly()));
        }
        this.owner.register(
            'helper:cannot-write',
            helper(() => false)
        );
    });

    const options = () => findAll('.ember-power-select-option').map((el) => el.textContent.replace(/\s+/g, ' ').trim());
    const pick = (text) => click(findAll('.ember-power-select-option').find((el) => el.textContent.includes(text)));

    test('a postcode with one ตำบล fills everything; auto-filled fields are marked', async function (assert) {
        this.set('place', place());
        await render(hbs`<Place::Form @resource={{this.place}} />`);

        await fillIn('[data-test-place-postcode]', '13170');
        assert.strictEqual(this.place.neighborhood, 'ลำไทร');
        assert.strictEqual(this.place.city, 'วังน้อย', 'อำเภอ → city');
        assert.strictEqual(this.place.province, 'พระนครศรีอยุธยา', 'จังหวัด → province');
        assert.dom('[data-test-place-auto="city"]').exists();
        assert.dom('[data-test-place-auto="province"]').exists();
    });

    test('a postcode with several ตำบล offers only those, each with อำเภอ · จังหวัด; picking one fills the rest', async function (assert) {
        this.set('place', place());
        await render(hbs`<Place::Form @resource={{this.place}} />`);

        await fillIn('[data-test-place-postcode]', '10210');
        assert.strictEqual(this.place.province, 'กรุงเทพมหานคร', 'shared จังหวัด is filled');
        assert.notOk(this.place.city, 'two เขต: not filled yet');
        if (!findAll('.ember-power-select-option').length) await click('[data-test-place-tambon]');
        assert.dom('.ember-power-select-group-name').hasText('Postcode 10210 has 3 sub-districts');
        assert.deepEqual(options(), ['สีกัน เขตดอนเมือง · กรุงเทพมหานคร', 'ดอนเมือง เขตดอนเมือง · กรุงเทพมหานคร', 'ทุ่งสองห้อง เขตหลักสี่ · กรุงเทพมหานคร']);

        await pick('สีกัน');
        assert.strictEqual(this.place.neighborhood, 'สีกัน');
        assert.strictEqual(this.place.city, 'ดอนเมือง');
        this.place.set('street1', '30 ถนนวิภาวดีรังสิต');
        await settled();
        assert.dom('[data-test-place-preview]').includesText('30 ถนนวิภาวดีรังสิต แขวงสีกัน เขตดอนเมือง กรุงเทพมหานคร 10210', 'Thai order, Bangkok แขวง / เขต');
        assert.dom('[data-test-place-preview]').doesNotIncludeText('THAILAND');
    });

    test('an unknown postcode says so inline and changes nothing else', async function (assert) {
        this.set('place', place({ neighborhood: 'ลำไทร' }));
        await render(hbs`<Place::Form @resource={{this.place}} />`);
        await fillIn('[data-test-place-postcode]', '99999');
        assert.dom('[data-test-place-postcode-unknown]').hasText('Postcode not found');
        assert.strictEqual(this.place.neighborhood, 'ลำไทร');
    });

    test('top-down: จังหวัด → อำเภอ → ตำบล fills the postcode; changing จังหวัด clears what no longer fits', async function (assert) {
        this.set('place', place());
        await render(hbs`<Place::Form @resource={{this.place}} />`);

        await click('[data-test-place-province]');
        await pick('กรุงเทพมหานคร');
        await click('[data-test-place-amphoe]');
        assert.deepEqual(options(), ['เขตดอนเมือง', 'เขตหลักสี่'], 'only the เขต of that จังหวัด');
        await pick('หลักสี่');
        await click('[data-test-place-tambon]');
        assert.deepEqual(options(), ['ทุ่งสองห้อง เขตหลักสี่ · กรุงเทพมหานคร'], 'only the แขวง of that เขต');
        await click('.ember-power-select-option');
        assert.strictEqual(this.place.postal_code, '10210', 'postcode filled');
        assert.dom('[data-test-place-auto="postal_code"]').exists();

        await click('[data-test-place-province]');
        await pick('พระนครศรีอยุธยา');
        assert.strictEqual(this.place.province, 'พระนครศรีอยุธยา');
        assert.notOk(this.place.city, 'อำเภอ of another จังหวัด cleared');
        assert.notOk(this.place.neighborhood, 'ตำบล cleared');
        assert.notOk(this.place.postal_code, 'postcode cleared');
    });

    test('ตำบล can be searched by name across the whole country', async function (assert) {
        this.set('place', place());
        await render(hbs`<Place::Form @resource={{this.place}} />`);
        await click('[data-test-place-tambon]');
        await fillIn('.ember-power-select-search-input', 'ลำไทร');
        assert.deepEqual(options(), ['ลำไทร อ.วังน้อย · พระนครศรีอยุธยา']);
        await click('.ember-power-select-option');
        assert.strictEqual(this.place.postal_code, '13170');
        assert.strictEqual(this.place.province, 'พระนครศรีอยุธยา');
    });

    test('an existing place opens as saved; a mismatch only warns', async function (assert) {
        const saved = { neighborhood: 'ลำไทร', city: 'วังน้อย', province: 'พระนครศรีอยุธยา', postal_code: '10210' };
        this.set('place', place({ ...saved }));
        await render(hbs`<Place::Form @resource={{this.place}} />`);
        assert.dom('[data-test-place-mismatch]').hasText("The area doesn't match the postcode");
        assert.deepEqual(
            { neighborhood: this.place.neighborhood, city: this.place.city, province: this.place.province, postal_code: this.place.postal_code },
            saved,
            'nothing changed on open'
        );
    });

    test('other countries: free-text City / State / Postcode, no cascade', async function (assert) {
        this.set('place', place({ country: 'US' }));
        await render(hbs`<Place::Form @resource={{this.place}} />`);
        assert.dom('[data-test-place-area="other"]').exists();
        assert.dom('[data-test-place-tambon]').doesNotExist();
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
