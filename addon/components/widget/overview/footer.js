import WidgetOverviewBaseComponent from './base';

/** "+07:00" -> "UTC+7", "+05:30" -> "UTC+5:30". */
export function utcLabel(offset) {
    const m = /^([+-])(\d{2}):(\d{2})$/.exec(offset ?? '');
    if (!m) return 'UTC';
    const [, sign, hh, mm] = m;
    const hours = String(Number(hh));
    return mm === '00' ? `UTC${sign}${hours}` : `UTC${sign}${hours}:${mm}`;
}

/** The navy bar under the overview: which time zone the figures are in, and when they were computed. */
export default class WidgetOverviewFooterComponent extends WidgetOverviewBaseComponent {
    static widgetId = 'fleet-ops-overview-footer-widget';

    get zoneText() {
        const range = this.data?.range;
        if (!range) return null;
        const offset = utcLabel(range.utc_offset);
        return range.timezone === 'Asia/Bangkok'
            ? this.intl.t('widget.overview.footer.timezone-th', { offset })
            : this.intl.t('widget.overview.footer.timezone', { zone: range.timezone, offset });
    }

    /** Server time of the payload (cached up to 60 s), shown in the company's time zone. */
    get updatedText() {
        const at = this.data?.generated_at;
        if (!at) return null;
        const time = new Intl.DateTimeFormat(this.locale, {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
            timeZone: this.data.range?.timezone || undefined,
        }).format(new Date(at));
        return this.intl.t('widget.overview.footer.updated', { time });
    }
}
