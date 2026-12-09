import { module, test } from 'qunit';
import { setupTest } from 'dummy/tests/helpers';

const DATA = {
    provinces: [
        ['พระนครศรีอยุธยา', 'Phra Nakhon Si Ayutthaya'],
        ['กรุงเทพมหานคร', 'Bangkok'],
    ],
    districts: [
        ['วังน้อย', 'Wang Noi', 0, 'อำเภอ'],
        ['พระนคร', 'Phra Nakhon', 1, 'เขต'],
    ],
    rows: [
        ['13170', 'ลำไทร', 'Lam Sai', 0, 'ตำบล', 14.2, 100.7],
        ['13170', 'วังน้อย', 'Wang Noi', 0, 'ตำบล', null, null],
        ['10200', 'พระบรมมหาราชวัง', 'Phra Borom Maha Ratchawang', 1, 'แขวง', null, null],
    ],
};

module('Unit | Service | thai-address', function (hooks) {
    setupTest(hooks);

    hooks.beforeEach(function () {
        this.service = this.owner.lookup('service:thai-address');
    });

    test('nothing is returned before the data is loaded', function (assert) {
        assert.deepEqual(this.service.lookupPostcode('13170'), []);
        assert.deepEqual(this.service.search('ลำไทร'), []);
    });

    test('a postcode lists every ตำบล it covers, with อำเภอ and จังหวัด', async function (assert) {
        await this.service.load(() => Promise.resolve(DATA));

        const found = this.service.lookupPostcode('13170');
        assert.deepEqual(
            found.map((e) => `${e.tambon}/${e.amphoe}/${e.province}`),
            ['ลำไทร/วังน้อย/พระนครศรีอยุธยา', 'วังน้อย/วังน้อย/พระนครศรีอยุธยา']
        );
        assert.deepEqual(this.service.lookupPostcode('1317'), [], 'only complete 5-digit postcodes');
        assert.deepEqual(this.service.lookupPostcode('99999'), []);
    });

    test('the place keeps the values in existing columns', async function (assert) {
        await this.service.load(() => Promise.resolve(DATA));
        const [entry] = this.service.lookupPostcode('13170');

        assert.deepEqual(this.service.placeFields(entry), { neighborhood: 'ลำไทร', city: 'วังน้อย', province: 'พระนครศรีอยุธยา', postal_code: '13170', country: 'TH' });
        assert.strictEqual(this.service.label(entry), 'ต.ลำไทร อ.วังน้อย จ.พระนครศรีอยุธยา 13170');
        const [bkk] = this.service.lookupPostcode('10200');
        assert.strictEqual(this.service.label(bkk), 'แขวงพระบรมมหาราชวัง เขตพระนคร กรุงเทพมหานคร 10200');
    });

    test('search matches Thai or English words in any order, prefixes ignored', async function (assert) {
        await this.service.load(() => Promise.resolve(DATA));

        assert.deepEqual(
            this.service.search('อ.วังน้อย ต.ลำไทร').map((e) => e.tambon),
            ['ลำไทร']
        );
        assert.deepEqual(
            this.service.search('wang noi').map((e) => e.tambon),
            ['วังน้อย', 'ลำไทร'],
            'a ตำบล whose own name starts with the words comes first'
        );
    });

    test('a failed load can be retried', async function (assert) {
        assert.false(await this.service.load(() => Promise.reject(new Error('offline'))));
        assert.true(this.service.failed);
        assert.true(await this.service.load(() => Promise.resolve(DATA)));
        assert.true(this.service.loaded);
    });

    test('a typed postcode: one ตำบล fills, several offer a choice unless the typed ตำบล is one of them', async function (assert) {
        this.service.setData(DATA);

        const one = await this.service.resolvePostcode('10200', { country: 'TH' });
        assert.strictEqual(one.fill.tambon, 'พระบรมมหาราชวัง');

        const several = await this.service.resolvePostcode('13170', { country: '' });
        assert.strictEqual(several.fill, null);
        assert.strictEqual(several.choices.length, 2);

        const kept = await this.service.resolvePostcode('13170', { country: 'th', tambon: 'วังน้อย' });
        assert.strictEqual(kept.fill.tambon, 'วังน้อย');

        assert.deepEqual(await this.service.resolvePostcode('10200', { country: 'US' }), { fill: null, choices: [] }, 'other countries untouched');
        assert.deepEqual(await this.service.resolvePostcode('102', { country: 'TH' }), { fill: null, choices: [] }, 'incomplete postcode');
    });
    test('round 2 F: cascade lists (จังหวัด → อำเภอ → ตำบล), prefixes ignored', async function (assert) {
        await this.service.load(() => Promise.resolve(DATA));
        assert.deepEqual(
            this.service.provinces().map((p) => p.name),
            ['กรุงเทพมหานคร', 'พระนครศรีอยุธยา'],
            'Thai order'
        );
        assert.deepEqual(
            this.service.districts('จ.พระนครศรีอยุธยา').map((d) => d.name),
            ['วังน้อย']
        );
        assert.deepEqual(
            this.service.tambons({ province: 'พระนครศรีอยุธยา', district: 'อำเภอวังน้อย' }).map((e) => e.tambon),
            ['ลำไทร', 'วังน้อย']
        );
        assert.deepEqual(
            this.service.tambons({ postcode: '10200' }).map((e) => e.tambon),
            ['พระบรมมหาราชวัง']
        );
        assert.deepEqual(this.service.tambons(), [], 'nothing to narrow by: empty (search covers the whole country)');
    });

    test('round 2 F: matches() checks saved values without changing them', async function (assert) {
        assert.strictEqual(this.service.matches({ country: 'TH', postal_code: '13170' }), null, 'not loaded: nothing to say');
        await this.service.load(() => Promise.resolve(DATA));
        assert.true(this.service.matches({ country: 'TH', neighborhood: 'ต.ลำไทร', city: 'วังน้อย', province: 'พระนครศรีอยุธยา', postal_code: '13170' }));
        assert.false(this.service.matches({ country: 'TH', neighborhood: 'พระบรมมหาราชวัง', city: 'พระนคร', province: 'กรุงเทพมหานคร', postal_code: '13170' }), 'ตำบล of another code');
        assert.false(this.service.matches({ country: 'TH', postal_code: '99999' }), 'unknown code');
        assert.strictEqual(this.service.matches({ country: 'TH' }), null, 'empty area');
        assert.strictEqual(this.service.matches({ country: 'US', postal_code: '10001' }), null, 'other countries are not checked');
    });

    test('round 2 F: address line in Thai order, Bangkok แขวง / เขต, no country', function (assert) {
        assert.strictEqual(
            this.service.addressLine({ country: 'TH', street1: '30 ถนนวิภาวดีรังสิต', neighborhood: 'สีกัน', city: 'ดอนเมือง', province: 'กรุงเทพมหานคร', postal_code: '10210' }),
            '30 ถนนวิภาวดีรังสิต แขวงสีกัน เขตดอนเมือง กรุงเทพมหานคร 10210'
        );
        assert.strictEqual(
            this.service.addressLine({ country: 'TH', street1: '99/1', neighborhood: 'ต.ลำไทร', city: 'อ.วังน้อย', province: 'จ.พระนครศรีอยุธยา', postal_code: '13170' }),
            '99/1 ตำบลลำไทร อำเภอวังน้อย จังหวัดพระนครศรีอยุธยา 13170',
            'typed prefixes are not doubled'
        );
        assert.strictEqual(this.service.addressLine({ country: 'US', street1: '1 Main St', city: 'Springfield', province: 'IL', postal_code: '62701' }), '1 Main St, Springfield, IL 62701');
    });
});
