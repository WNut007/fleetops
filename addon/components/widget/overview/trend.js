import WidgetOverviewBaseComponent, { themeColor } from './base';

/** Orders per day (bars) with the exception rate and, once recorded, the on-time rate (lines, right axis in %). */
export default class WidgetOverviewTrendComponent extends WidgetOverviewBaseComponent {
    static widgetId = 'fleet-ops-overview-trend-widget';

    get trend() {
        return this.data?.trend ?? null;
    }

    get hasData() {
        return (this.trend?.orders ?? []).some((n) => n > 0);
    }

    get hasOnTime() {
        return Array.isArray(this.trend?.on_time_rate);
    }

    get labels() {
        return (this.trend?.labels ?? []).map((day) => this.formatDay(day));
    }

    get datasets() {
        const t = this.trend;
        const bar = themeColor('--progress', '#3b82f6');
        const exc = themeColor('--text-muted', '#9ca3af');
        const onTime = themeColor('--text', '#111827');
        const sets = [
            {
                type: 'line',
                label: this.intl.t('widget.overview.trend.exception-rate'),
                data: t.exception_rate.map((v) => v ?? 0),
                borderColor: exc,
                backgroundColor: exc,
                borderWidth: 1.5,
                pointRadius: 0,
                yAxisID: 'pct',
                order: 1,
            },
            {
                type: 'bar',
                label: this.intl.t('widget.overview.trend.orders'),
                data: t.orders,
                backgroundColor: /^#[0-9a-f]{6}$/i.test(bar) ? `${bar}b3` : bar,
                borderRadius: 2,
                yAxisID: 'count',
                order: 2,
            },
        ];
        if (this.hasOnTime) {
            sets.unshift({
                type: 'line',
                label: this.intl.t('widget.overview.trend.on-time'),
                data: t.on_time_rate,
                borderColor: onTime,
                backgroundColor: onTime,
                borderWidth: 1.5,
                pointRadius: 2,
                yAxisID: 'pct',
                order: 0,
            });
        }
        return sets;
    }

    get chartOptions() {
        const grid = themeColor('--border', '#e5e7eb');
        const tick = themeColor('--text-muted', '#6b7280');
        return {
            responsive: true,
            maintainAspectRatio: false,
            // Drawn once, final: a resize mid-animation left points bunched at the left edge.
            animation: false,
            interaction: { mode: 'index', intersect: false },
            plugins: { legend: { display: false } },
            scales: {
                x: { grid: { display: false }, ticks: { color: tick, maxTicksLimit: 7, maxRotation: 0 } },
                // suggestedMax: a small fleet can have more issues than orders on a day (> 100%); the axis grows instead of clipping.
                pct: { position: 'left', min: 0, suggestedMax: 100, grid: { color: grid }, ticks: { color: tick, callback: (v) => `${v}%`, maxTicksLimit: 5 } },
                count: { position: 'right', beginAtZero: true, grid: { display: false }, ticks: { color: tick, precision: 0, maxTicksLimit: 5 } },
            },
        };
    }
}
