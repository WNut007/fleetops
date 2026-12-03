import Component from '@glimmer/component';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import store from '../../../utils/dashboard-overview-store';

/** Intl locale for the console locale; Thai dates keep the Gregorian year (2026, as in the mockup). */
export function intlLocale(locale) {
    const code = String(locale ?? 'en-us').toLowerCase();
    if (code.startsWith('th')) return 'th-TH-u-ca-gregory';
    const [lang, region] = code.split('-');
    return region ? `${lang}-${region.toUpperCase()}` : lang;
}

/** Percent change from previous to value, one decimal; null when there is no base to compare with. */
export function percentChange(value, previous) {
    if (typeof value !== 'number' || typeof previous !== 'number' || previous === 0) return null;
    return Math.round(((value - previous) / previous) * 1000) / 10;
}

/** A CSS custom property of the current theme, read from the document (charts need concrete colours). */
export function themeColor(name, fallback) {
    if (typeof document === 'undefined') return fallback;
    const value = getComputedStyle(document.body || document.documentElement)
        .getPropertyValue(name)
        .trim();
    return value || fallback;
}

/**
 * Base of the overview dashboard widgets: the shared store (one request for the whole page), the
 * range, and number / date / delta formatting in the console locale.
 */
export default class WidgetOverviewBaseComponent extends Component {
    @service fetch;
    @service intl;

    store = store;

    constructor() {
        super(...arguments);
        this.store.load(this.fetch);
    }

    get data() {
        return this.store.data;
    }

    get isLoading() {
        return this.store.isLoading && !this.store.data;
    }

    get error() {
        return this.store.data ? null : this.store.error;
    }

    /**
     * Key for the {{#each}} around a <Chart>: the chart component draws once on insert and ignores later
     * argument changes, so a new payload or a language switch must re-create it.
     */
    get chartKeys() {
        return [`${this.intl.primaryLocale}:${this.store.version}`];
    }

    get locale() {
        return intlLocale(this.intl.primaryLocale);
    }

    formatNumber(value, digits = 0) {
        if (typeof value !== 'number' || !Number.isFinite(value)) return '–';
        return new Intl.NumberFormat(this.locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
    }

    formatDay(iso, options = { day: 'numeric', month: 'short' }) {
        if (!iso) return '';
        const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
        return new Intl.DateTimeFormat(this.locale, options).format(new Date(y, m - 1, d));
    }

    formatDateTime(iso) {
        if (!iso) return '';
        return new Intl.DateTimeFormat(this.locale, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
    }

    /**
     * A change line: arrow, percent, and whether it is good. `higherIsBetter` decides the colour
     * (more orders is good, more exceptions is not).
     */
    delta(value, previous, { higherIsBetter = true } = {}) {
        const change = percentChange(value, previous);
        if (change === null) return null;
        const up = change > 0;
        const flat = change === 0;
        return {
            arrow: flat ? '–' : up ? '▲' : '▼',
            text: `${this.formatNumber(Math.abs(change), 1)}%`,
            tone: flat ? 'flat' : up === higherIsBetter ? 'good' : 'bad',
        };
    }

    @action refresh() {
        this.store.refresh(this.fetch);
    }
}
