import WidgetOverviewBaseComponent, { themeColor } from './base';

/** Exceptions (Issues module) per day of the range, with the busiest / quietest day and the daily average. */
export default class WidgetOverviewExceptionsDailyComponent extends WidgetOverviewBaseComponent {
    static widgetId = 'fleet-ops-overview-exceptions-daily-widget';

    get days() {
        return Object.entries(this.data?.exceptions_daily ?? {});
    }

    get hasData() {
        return this.days.some(([, n]) => n > 0);
    }

    get labels() {
        return this.days.map(([day]) => this.formatDay(day));
    }

    get datasets() {
        const color = themeColor('--text', '#1f2937');
        return [
            {
                label: this.intl.t('widget.overview.exceptions.title'),
                data: this.days.map(([, n]) => n),
                borderColor: color,
                backgroundColor: color,
                borderWidth: 1.5,
                pointRadius: 2.5,
                tension: 0,
            },
        ];
    }

    get chartOptions() {
        const grid = themeColor('--border', '#e5e7eb');
        const tick = themeColor('--text-muted', '#6b7280');
        return {
            responsive: true,
            maintainAspectRatio: false,
            // Drawn once, final: a resize mid-animation left points bunched at the left edge.
            animation: false,
            plugins: { legend: { display: false }, tooltip: { mode: 'index', intersect: false } },
            scales: {
                x: { grid: { display: false }, ticks: { color: tick, maxTicksLimit: 7, maxRotation: 0 } },
                y: { beginAtZero: true, grid: { color: grid }, ticks: { color: tick, precision: 0, maxTicksLimit: 5 } },
            },
        };
    }

    get summary() {
        const days = this.days;
        if (!days.length) return null;
        const max = days.reduce((a, b) => (b[1] > a[1] ? b : a));
        const min = days.reduce((a, b) => (b[1] < a[1] ? b : a));
        const avg = days.reduce((sum, [, n]) => sum + n, 0) / days.length;
        const fmt = (day) => this.formatDay(day, { day: 'numeric', month: 'short', year: 'numeric' });
        return {
            max: { day: fmt(max[0]), count: this.formatNumber(max[1]) },
            min: { day: fmt(min[0]), count: this.formatNumber(min[1]) },
            avg: this.formatNumber(avg, avg < 10 ? 1 : 0),
        };
    }
}
