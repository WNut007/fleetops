import { module, test } from 'qunit';
import { fill, fillFromPostcode, isPostcodeValid, suggestions } from '@fleetbase/fleetops-engine/utils/thai-address-entry';

const BKK = 'กรุงเทพมหานคร';
const AYA = 'พระนครศรีอยุธยา';
const row = (p, pe, d, s, z) => ({ p, pe, d, s, z });
const ROWS = [
    row(BKK, 'Bangkok', 'ดอนเมือง', 'สีกัน', '10210'),
    row(BKK, 'Bangkok', 'ดอนเมือง', 'ดอนเมือง', '10210'),
    row(BKK, 'Bangkok', 'หลักสี่', 'ทุ่งสองห้อง', '10210'),
    row(AYA, 'Phra Nakhon Si Ayutthaya', 'วังน้อย', 'ลำไทร', '13170'),
    row(AYA, 'Phra Nakhon Si Ayutthaya', 'บางไทร', 'บางไทร', '13190'),
    row(AYA, 'Phra Nakhon Si Ayutthaya', 'บางไทร', 'ช้างใหญ่', '13290'),
];
const none = { province: '', post: '', district: '', sub: '' };

/** Same results as ShipCode QMS wwwroot/js/th-address.js. */
module('Unit | Utility | thai-address-entry', function () {
    test('lists: text and the line under it, per box', function (assert) {
        const of = (kind, text, current = none) => suggestions(ROWS, kind, text, current).map((item) => `${item.text} | ${item.sub}`);
        assert.deepEqual(of('province', 'ayut'), [`${AYA} | Phra Nakhon Si Ayutthaya`], 'English finds the จังหวัด');
        assert.deepEqual(of('district', 'วัง'), [`อ.วังน้อย | จ.${AYA} · 13170`], 'one postcode in the อำเภอ: shown');
        assert.deepEqual(of('district', 'บางไทร'), [`อ.บางไทร | จ.${AYA}`], 'two postcodes: not shown');
        assert.deepEqual(of('sub', 'สีกัน'), [`แขวงสีกัน | เขตดอนเมือง · ${BKK} · 10210`]);
        assert.deepEqual(of('post', '131'), [`13170 | ต.ลำไทร · อ.วังน้อย · จ.${AYA}`, `13190 | ต.บางไทร · อ.บางไทร · จ.${AYA}`]);
        assert.strictEqual(of('sub', '', { ...none, province: AYA, district: 'บางไทร' }).length, 2, 'only what agrees with the other boxes');
        assert.strictEqual(of('sub', 'สีกัน', { ...none, province: AYA }).length, 1, 'nothing agrees: the whole country');
    });

    test('a choice fills the boxes above, clears what no longer fits and fills a single candidate left', function (assert) {
        assert.deepEqual(fill(ROWS, none, ROWS[0], 'sub'), { province: BKK, post: '10210', district: 'ดอนเมือง', sub: 'สีกัน' });
        assert.deepEqual(fill(ROWS, none, { p: AYA, d: 'วังน้อย', z: '13170' }, 'district'), { province: AYA, post: '13170', district: 'วังน้อย', sub: 'ลำไทร' });
        assert.deepEqual(
            fill(ROWS, { province: BKK, post: '10210', district: 'หลักสี่', sub: 'ทุ่งสองห้อง' }, { p: AYA }, 'province'),
            { province: AYA, post: '', district: '', sub: '' },
            'another จังหวัด clears the rest'
        );
        assert.strictEqual(fill(ROWS, { ...none, province: 'จ.พระนครศรีอยุธยา' }, { p: AYA, d: 'บางไทร' }, 'district').sub, '', 'two ตำบล left: the user picks');
    });

    test('a full postcode: one place or one district fills, several districts fill the จังหวัด only, unknown does nothing', function (assert) {
        assert.deepEqual(fillFromPostcode(ROWS, none, '13170'), { values: { province: AYA, post: '13170', district: 'วังน้อย', sub: 'ลำไทร' }, done: true });
        const oneDistrict = ROWS.filter((r) => r.d !== 'หลักสี่');
        assert.deepEqual(fillFromPostcode(oneDistrict, none, '10210'), { values: { province: BKK, post: '10210', district: 'ดอนเมือง', sub: '' }, done: true });
        assert.deepEqual(fillFromPostcode(ROWS, { ...none, post: '10210' }, '10210'), { values: { province: BKK, post: '10210', district: '', sub: '' }, done: false });
        assert.strictEqual(fillFromPostcode(ROWS, none, '99999'), null);
    });

    test('postcode: empty or 5 digits', function (assert) {
        assert.deepEqual(['', null, '10210', '1021', '1021a', '102100'].map(isPostcodeValid), [true, true, true, false, false, false]);
    });
});
