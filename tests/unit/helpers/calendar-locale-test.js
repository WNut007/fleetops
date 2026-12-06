import { module, test } from 'qunit';
import { calendarLocale } from '@fleetbase/fleetops-engine/helpers/calendar-locale';
import { schedulerHeaderStyle } from '@fleetbase/fleetops-engine/helpers/scheduler-header-style';

module('Unit | Helper | calendar-locale + scheduler-header-style', function () {
    test('Thai keeps Gregorian (C.E.) years; other locales pass through', function (assert) {
        assert.strictEqual(calendarLocale('th-th'), 'th-TH-u-ca-gregory');
        assert.strictEqual(calendarLocale('TH'), 'th-TH-u-ca-gregory');
        assert.strictEqual(calendarLocale('en-us'), 'en-us');
        assert.strictEqual(calendarLocale(undefined), 'en');
        assert.ok(new Intl.DateTimeFormat(calendarLocale('th-th'), { year: 'numeric' }).format(new Date('2026-12-06')).includes('2026'), 'year 2026, not 2569');
    });

    test('header style takes translated words and strips quotes / backslashes', function (assert) {
        assert.strictEqual(String(schedulerHeaderStyle(['คนขับ', 'งาน/วัน'])), '--sc-res-head: "คนขับ"; --sc-res-head-end: "งาน/วัน";');
        assert.strictEqual(String(schedulerHeaderStyle(['a"b\\c', null])), '--sc-res-head: "abc"; --sc-res-head-end: "";');
    });
});
