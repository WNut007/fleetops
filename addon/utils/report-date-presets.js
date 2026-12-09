/**
 * Date presets of the report filter bar: วันนี้, เมื่อวาน, 7 วัน, เดือนนี้, เดือนก่อน, กำหนดเอง.
 * Ranges are whole local days as `YYYY-MM-DD` (the server applies the company's time zone).
 */
export const DATE_PRESETS = ['today', 'yesterday', 'last_7_days', 'this_month', 'last_month', 'custom'];

export const DEFAULT_DATE_PRESET = 'this_month';

export function ymd(date) {
    const pad = (n) => String(n).padStart(2, '0');

    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * @param {string} preset
 * @param {Date} [now]
 * @returns {{from: string, to: string}|null} null for `custom`
 */
export default function reportDateRange(preset, now = new Date()) {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const day = (offset) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);

    switch (preset) {
        case 'today':
            return { from: ymd(today), to: ymd(today) };
        case 'yesterday':
            return { from: ymd(day(-1)), to: ymd(day(-1)) };
        case 'last_7_days':
            return { from: ymd(day(-6)), to: ymd(today) };
        case 'this_month':
            return { from: ymd(new Date(today.getFullYear(), today.getMonth(), 1)), to: ymd(today) };
        case 'last_month':
            return { from: ymd(new Date(today.getFullYear(), today.getMonth() - 1, 1)), to: ymd(new Date(today.getFullYear(), today.getMonth(), 0)) };
        default:
            return null;
    }
}

const THAI_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-12-01` → `1 ธ.ค. 2026` (the shared Thai date format, Gregorian year). */
export function formatReportDate(value, locale = 'th') {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '');
    if (!match) {
        return '';
    }
    const months = String(locale).startsWith('th') ? THAI_MONTHS : EN_MONTHS;

    return `${Number(match[3])} ${months[Number(match[2]) - 1]} ${match[1]}`;
}

export function formatReportRange(from, to, locale = 'th') {
    if (!from || !to) {
        return '';
    }

    return from === to ? formatReportDate(from, locale) : `${formatReportDate(from, locale)} – ${formatReportDate(to, locale)}`;
}
