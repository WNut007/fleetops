import Helper from '@ember/component/helper';
import { inject as service } from '@ember/service';

/**
 * The calendar locale for the current UI language, recomputed when the language changes. Thai keeps Gregorian
 * (C.E.) years — the plain "th" locale would print Buddhist-era years.
 *
 * A helper, not a controller getter: it resolves the intl service the same way the {{t}} helper does, so it follows the
 * language the page is actually shown in (9b-2: the scheduler title and resource header stayed English).
 *
 *   {{(calendar-locale)}} → "th-TH-u-ca-gregory" | "en-us" | ...
 */
export function calendarLocale(locale) {
    const value = String(locale ?? 'en').toLowerCase();
    return value.startsWith('th') ? 'th-TH-u-ca-gregory' : value;
}

export default class CalendarLocaleHelper extends Helper {
    @service intl;

    constructor() {
        super(...arguments);
        this.intl.onLocaleChanged(this.recompute, this);
    }

    compute() {
        return calendarLocale(this.intl.primaryLocale);
    }
}
