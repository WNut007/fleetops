import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { inject as service } from '@ember/service';
import { task, timeout } from 'ember-concurrency';
import reportDateRange, { DATE_PRESETS, DEFAULT_DATE_PRESET, formatReportRange } from '@fleetbase/fleetops-engine/utils/report-date-presets';

/** Loading feedback shows only when an action takes longer than this. */
const LOADING_DELAY = 300;
const POLL_INTERVAL = 5000;
const POLL_LIMIT = 120;

/**
 * One report: header (title, description, ทำสำเนาเพื่อแก้, บันทึกตัวกรอง, ส่งออก ▾), filter bar (date
 * range with presets, report filters, จัดกลุ่มตาม, แสดงผล / ล้างตัวกรอง), KPI strip, results table with
 * column chooser and paging. Used for standard reports (`@definition`) and saved builder reports
 * (no definition: columns come with the first run).
 */
export default class ReportCentreReportComponent extends Component {
    @service reportCentre;
    @service intl;
    @service hostRouter;
    @service notifications;

    @tracked datePreset = DEFAULT_DATE_PRESET;
    @tracked from;
    @tracked to;
    @tracked filters = {};
    @tracked grouping;
    @tracked sort;
    @tracked direction;
    @tracked page = 1;
    @tracked perPage = 50;
    @tracked hiddenColumns = [];

    @tracked result;
    @tracked error;
    @tracked showRunLoading = false;

    @tracked exporting;
    @tracked showExportLoading = false;
    @tracked exportError;
    @tracked exportJob;

    @tracked presetName = '';
    @tracked presetFormOpen = false;
    @tracked presetError;
    @tracked presets = [];

    // ── Setup ────────────────────────────────────────────────────────────────

    @action setup() {
        const definition = this.args.definition;
        this.presets = (this.args.presets ?? []).filter((preset) => preset.template === this.args.key);
        this.result = null;
        this.error = null;
        this.exportError = null;
        this.exportJob = null;
        this.applyDefaults(definition);
        this.runTask.perform();
    }

    applyDefaults(definition) {
        this.datePreset = DEFAULT_DATE_PRESET;
        const range = reportDateRange(DEFAULT_DATE_PRESET);
        this.from = range.from;
        this.to = range.to;
        this.filters = {};
        this.grouping = definition?.default_grouping ?? 'none';
        this.sort = definition?.default_sort?.column;
        this.direction = definition?.default_sort?.direction ?? 'asc';
        this.page = 1;
        this.perPage = 50;
        this.hiddenColumns = [];
    }

    // ── Header ───────────────────────────────────────────────────────────────

    get isTemplate() {
        return this.args.source?.type === 'template';
    }

    get title() {
        return this.args.definition?.title ?? this.args.title;
    }

    get description() {
        return this.args.definition?.description;
    }

    get badge() {
        return this.args.definition?.badge;
    }

    get copyable() {
        return this.isTemplate && this.args.definition?.copyable;
    }

    // ── Filters ──────────────────────────────────────────────────────────────

    get datePresets() {
        return DATE_PRESETS.map((key) => ({ key, label: this.intl.t(`report-centre.range.${key}`) }));
    }

    get rangeLabel() {
        return formatReportRange(this.from, this.to, this.intl.primaryLocale);
    }

    get rangeValid() {
        return Boolean(this.from && this.to && this.from <= this.to);
    }

    get reportFilters() {
        return (this.args.definition?.filters ?? []).map((filter) => ({
            ...filter,
            selected: filter.options.filter((option) => (this.filters[filter.key] ?? []).includes(option.value)),
        }));
    }

    get groupings() {
        const groupings = this.args.definition?.groupings ?? [];
        if (!groupings.length) {
            return [];
        }

        return [{ key: 'none', label: this.intl.t('report-centre.group.none') }, ...groupings];
    }

    get hasFilters() {
        return (
            Object.values(this.filters).some((values) => values?.length) || this.datePreset !== DEFAULT_DATE_PRESET || this.grouping !== (this.args.definition?.default_grouping ?? 'none')
        );
    }

    @action selectDatePreset(event) {
        const preset = event.target.value;
        this.datePreset = preset;
        const range = reportDateRange(preset);
        if (range) {
            this.from = range.from;
            this.to = range.to;
        }
    }

    @action setDate(which, event) {
        this[which] = event.target.value;
        this.datePreset = 'custom';
    }

    @action setFilter(key, options) {
        this.filters = { ...this.filters, [key]: (options ?? []).map((option) => option.value) };
    }

    @action setGrouping(event) {
        this.grouping = event.target.value;
    }

    @action show() {
        this.page = 1;
        this.runTask.perform();
    }

    @action clear() {
        this.applyDefaults(this.args.definition);
        this.runTask.perform();
    }

    // ── Run ──────────────────────────────────────────────────────────────────

    requestBody() {
        return {
            from: this.from,
            to: this.to,
            filters: this.filters,
            group_by: this.grouping,
            sort: this.sort,
            direction: this.direction,
            page: this.page,
            per_page: this.perPage,
            columns: this.visibleColumnKeys,
        };
    }

    @task({ restartable: true }) *runTask() {
        if (!this.rangeValid) {
            this.error = this.intl.t('report-centre.errors.range');
            return;
        }

        this.error = null;
        const loading = setTimeout(() => (this.showRunLoading = true), LOADING_DELAY);
        try {
            this.result = yield this.reportCentre.run(this.args.source, this.requestBody());
            this.page = this.result.meta?.page ?? this.page;
        } catch (error) {
            this.error = error?.message ?? String(error);
        } finally {
            clearTimeout(loading);
            this.showRunLoading = false;
        }
    }

    // ── Table ────────────────────────────────────────────────────────────────

    /** Every column the report offers (definition, or the first run for saved reports). */
    get allColumns() {
        return this.args.definition?.columns ?? this.result?.columns ?? [];
    }

    get groupColumn() {
        if (!this.result?.grouping) {
            return null;
        }

        return (this.args.definition?.groupings ?? []).find((grouping) => grouping.key === this.result.grouping)?.column ?? null;
    }

    get chooserColumns() {
        return this.allColumns.filter((column) => column.visible !== false);
    }

    /** Columns requested from the server (and exported): the visible ones minus those the user hid. */
    get visibleColumnKeys() {
        if (!this.hiddenColumns.length) {
            return null;
        }

        return this.chooserColumns.map((column) => column.key).filter((key) => !this.hiddenColumns.includes(key));
    }

    /** Columns drawn on screen: as returned, without the one the groups repeat. */
    get tableColumns() {
        return (this.result?.columns ?? []).filter((column) => column.key !== this.groupColumn);
    }

    get hasResult() {
        return Boolean(this.result);
    }

    get kpis() {
        return this.result?.kpis ?? [];
    }

    get meta() {
        return this.result?.meta;
    }

    get paginationMeta() {
        const meta = this.meta;
        if (!meta) {
            return null;
        }

        return { total: meta.total, from: meta.from, to: meta.to, current_page: meta.page, last_page: meta.last_page, per_page: meta.per_page };
    }

    /** Changes when the result page changes, so the shared pager is re-created on it. */
    get pagerKey() {
        return `${this.meta?.page}-${this.meta?.last_page}-${this.meta?.per_page}`;
    }

    get total() {
        return this.meta?.total ?? 0;
    }

    @action sortBy(column) {
        if (!column.sortable) {
            return;
        }
        if (this.sort === column.key) {
            this.direction = this.direction === 'asc' ? 'desc' : 'asc';
        } else {
            this.sort = column.key;
            this.direction = column.numeric ? 'desc' : 'asc';
        }
        this.page = 1;
        this.runTask.perform();
    }

    @action toggleColumn(key) {
        const hidden = this.hiddenColumns.includes(key) ? this.hiddenColumns.filter((k) => k !== key) : [...this.hiddenColumns, key];
        if (hidden.length >= this.chooserColumns.length) {
            return; // keep at least one column
        }
        this.hiddenColumns = hidden;
        this.runTask.perform();
    }

    @action goToPage(page) {
        this.page = page;
        this.runTask.perform();
    }

    @action setPerPage(event) {
        this.perPage = Number(event.target.value);
        this.page = 1;
        this.runTask.perform();
    }

    get perPageOptions() {
        return this.args.definition?.per_page_options ?? [25, 50, 100];
    }

    // ── Export ───────────────────────────────────────────────────────────────

    @action export(format) {
        this.exportTask.perform(format);
    }

    @action retryExport() {
        if (this.exportError) {
            this.exportTask.perform(this.exportError.format);
        }
    }

    @action dismissExport() {
        this.exportError = null;
        this.exportJob = null;
        this.pollTask.cancelAll();
    }

    @task({ drop: true }) *exportTask(format) {
        this.exporting = format;
        this.exportError = null;
        const loading = setTimeout(() => (this.showExportLoading = true), LOADING_DELAY);
        try {
            const body = { ...this.requestBody(), format, page: 1 };
            const outcome = yield this.reportCentre.export(this.args.source, body);
            if (outcome.queued) {
                this.exportJob = outcome.export;
                this.pollTask.perform(outcome.export.id);
            }
        } catch (error) {
            this.exportError = { format, message: error?.message ?? String(error) };
        } finally {
            clearTimeout(loading);
            this.showExportLoading = false;
            this.exporting = null;
        }
    }

    /** Follows a background export so the page shows its link too (the bell is the main signal). */
    @task({ restartable: true }) *pollTask(id) {
        for (let i = 0; i < POLL_LIMIT; i++) {
            yield timeout(POLL_INTERVAL);
            try {
                const { export: job } = yield this.reportCentre.exportStatus(id);
                this.exportJob = job;
                if (job.status !== 'pending') {
                    return;
                }
            } catch {
                return;
            }
        }
    }

    // ── Copy & presets ───────────────────────────────────────────────────────

    @task({ drop: true }) *copyTask() {
        try {
            const { report } = yield this.reportCentre.copyToBuilder(this.args.key);
            this.notifications.success(this.intl.t('report-centre.copy.done'));
            this.hostRouter.transitionTo('console.fleet-ops.analytics.reports.index.edit', report.id);
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @action togglePresetForm() {
        this.presetFormOpen = !this.presetFormOpen;
        this.presetError = null;
    }

    @action setPresetName(event) {
        this.presetName = event.target.value;
    }

    @task({ drop: true }) *savePresetTask(event) {
        event?.preventDefault?.();
        const name = this.presetName.trim();
        if (!name) {
            this.presetError = this.intl.t('report-centre.preset.name-required');
            return;
        }
        try {
            const { preset } = yield this.reportCentre.savePreset({
                template: this.args.key,
                name,
                range: { preset: this.datePreset, from: this.from, to: this.to },
                request: { ...this.requestBody(), page: 1 },
            });
            this.presets = [...this.presets, preset];
            this.presetName = '';
            this.presetFormOpen = false;
            this.notifications.success(this.intl.t('report-centre.preset.saved'));
        } catch (error) {
            this.presetError = error?.message ?? String(error);
        }
    }

    @action applyPreset(event) {
        const preset = this.presets.find((p) => p.id === event.target.value);
        if (!preset) {
            return;
        }
        const request = preset.request ?? {};
        this.datePreset = preset.range?.preset ?? 'custom';
        const range = reportDateRange(this.datePreset) ?? { from: preset.range?.from, to: preset.range?.to };
        this.from = range.from ?? this.from;
        this.to = range.to ?? this.to;
        this.filters = request.filters ?? {};
        this.grouping = request.group_by ?? this.args.definition?.default_grouping ?? 'none';
        this.sort = request.sort ?? this.sort;
        this.direction = request.direction ?? this.direction;
        this.perPage = request.per_page ?? 50;
        this.hiddenColumns = request.columns ? this.chooserColumns.map((c) => c.key).filter((key) => !request.columns.includes(key)) : [];
        this.page = 1;
        this.runTask.perform();
    }

    @task *deletePresetTask(preset) {
        try {
            yield this.reportCentre.deletePreset(preset.id);
            this.presets = this.presets.filter((p) => p.id !== preset.id);
        } catch (error) {
            this.notifications.serverError(error);
        }
    }
}
