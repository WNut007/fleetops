import Controller from '@ember/controller';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action, computed } from '@ember/object';
import { task, timeout } from 'ember-concurrency';
import { format, startOfWeek, endOfWeek, addDays } from 'date-fns';
import { Tooltip } from '@fleetbase/ember-ui/utils/floating';
import escapeHtml from '../../../utils/escape-html';

/** Shift name by start hour: 05-11 morning, 12-17 afternoon, otherwise night. */
function shiftKind(start) {
    const h = start.getHours();
    if (h >= 5 && h < 12) return 'morning';
    if (h >= 12 && h < 18) return 'afternoon';
    return 'night';
}

const two = (n) => String(n).padStart(2, '0');

/**
 * ตาราง Fleet (cc-review-1 §4, docs/ui-mockups/fleetcal.png): month / week / day calendar of driver shifts.
 * Month and week = day cells with one small card per (team, shift window): "กะเช้า 06–14", team, number of drivers,
 * coloured by team; more than 2 -> "+N กะ"; a "คนขับ N" line at the bottom of each day. Day = drivers x hours with the
 * individual shifts (drag to move, click to edit). Left panel: driver / team search, team checkboxes, week summary.
 * Teams are the fleets of the operations monitor (same endpoint, read only).
 * "Required drivers per day" is not stored anywhere, so the day line shows the scheduled count only (logged).
 */
export default class OperationsSchedulerFleetScheduleController extends Controller {
    @service modalsManager;
    @service notifications;
    @service store;
    @service fetch;
    @service intl;
    @service abilities;

    @tracked drivers = [];
    @tracked scheduleItems = [];
    @tracked exceptions = [];
    @tracked teams = [];
    @tracked calendarApi = null;
    @tracked viewRange = 'month';
    @tracked viewDate = new Date();
    @tracked visibleStart = null;
    @tracked visibleEnd = null;
    @tracked hiddenTeams = new Set();
    @tracked driverQuery = '';
    @tracked driverFilter = '';

    // ── Calendar window ───────────────────────────────────────────────────────

    get windowStart() {
        return (this.visibleStart ?? startOfWeek(new Date(), { weekStartsOn: 1 })).toISOString();
    }

    get windowEnd() {
        return (this.visibleEnd ?? addDays(endOfWeek(new Date(), { weekStartsOn: 1 }), 28)).toISOString();
    }

    get calendarView() {
        return { month: 'dayGridMonth', week: 'dayGridWeek', day: 'resourceTimelineDay' }[this.viewRange] ?? 'dayGridMonth';
    }

    /** "ธันวาคม 2026" (month), "7–13 ธ.ค. 2026" (week), "7 ธ.ค. 2026" (day) in the UI language, C.E. years. */
    get rangeLabel() {
        const locale = this.intl.primaryLocale ?? 'en-us';
        const date = this.viewDate ?? new Date();
        if (this.viewRange === 'month') return new Intl.DateTimeFormat(locale, { calendar: 'gregory', month: 'long', year: 'numeric' }).format(date);
        const fmt = new Intl.DateTimeFormat(locale, { calendar: 'gregory', day: 'numeric', month: 'short', year: 'numeric' });
        if (this.viewRange === 'day' || !this.visibleStart || !this.visibleEnd) return fmt.format(date);
        const last = new Date(this.visibleEnd.getTime() - 1);
        return typeof fmt.formatRange === 'function' ? fmt.formatRange(this.visibleStart, last) : `${fmt.format(this.visibleStart)} – ${fmt.format(last)}`;
    }

    // ── Teams ─────────────────────────────────────────────────────────────────

    /** driver id/uuid/public_id -> team */
    @computed('teams.[]')
    get teamOfDriver() {
        const map = new Map();
        for (const team of this.teams) {
            for (const key of team.driverKeys) if (!map.has(key)) map.set(key, team);
        }
        return map;
    }

    teamFor(driver) {
        if (!driver) return null;
        return this.teamOfDriver.get(driver.id) ?? this.teamOfDriver.get(driver.public_id) ?? this.teamOfDriver.get(driver.uuid) ?? null;
    }

    /** Teams for the left panel: colour, number of drivers, ticked or not. */
    @computed('teams.[]', 'hiddenTeams', 'drivers.[]')
    get teamRows() {
        const rows = this.teams.map((team) => ({ ...team, visible: !this.hiddenTeams.has(team.id) }));
        const loose = this.drivers.filter((driver) => !this.teamFor(driver)).length;
        if (loose) rows.push({ id: 'none', name: this.intl.t('scheduler.no-team'), color: 0, count: loose, visible: !this.hiddenTeams.has('none') });
        return rows;
    }

    /** Drivers that pass the team checkboxes and the search (name, phone or team name). */
    @computed('drivers.[]', 'teams.[]', 'hiddenTeams', 'driverFilter')
    get visibleDrivers() {
        const q = (this.driverFilter ?? '').trim().toLowerCase();
        return this.drivers.filter((driver) => {
            const team = this.teamFor(driver);
            if (this.hiddenTeams.has(team?.id ?? 'none')) return false;
            if (!q) return true;
            return [driver.name, driver.phone, team?.name].filter(Boolean).some((value) => String(value).toLowerCase().includes(q));
        });
    }

    // ── Calendar data ─────────────────────────────────────────────────────────

    @computed('visibleDrivers.[]')
    get calendarResources() {
        return this.visibleDrivers.map((driver) => ({ id: driver.id, title: driver.name, extendedProps: { driver } }));
    }

    /** Shifts of the visible drivers, each with its driver and team. */
    @computed('scheduleItems.[]', 'visibleDrivers.[]', 'teams.[]')
    get visibleShifts() {
        const byId = new Map(this.visibleDrivers.map((driver) => [driver.id, driver]));
        return this.scheduleItems
            .filter((item) => byId.has(item.assignee_uuid) && item.start_at && item.end_at && item.status !== 'cancelled')
            .map((item) => {
                const driver = byId.get(item.assignee_uuid);
                return { item, driver, team: this.teamFor(driver), start: new Date(item.start_at), end: new Date(item.end_at) };
            });
    }

    shiftLabel(start, end) {
        return `${this.intl.t('scheduler.shift-' + shiftKind(start))} ${two(start.getHours())}–${two(end.getHours())}`;
    }

    @computed('visibleShifts.[]', 'exceptions.[]', 'viewRange')
    get events() {
        if (this.viewRange === 'day') {
            const shifts = this.visibleShifts.map(({ item, driver, team, start, end }) => ({
                id: item.id,
                resourceId: item.assignee_uuid,
                title: this.shiftLabel(start, end),
                start,
                end,
                backgroundColor: 'transparent',
                extendedProps: { scheduleItem: item, driver, team, kind: 'shift' },
            }));
            const off = this.exceptions
                .filter((exception) => exception.status === 'approved')
                .map((exception) => ({
                    id: `exc-${exception.id}`,
                    resourceId: exception.subject_uuid,
                    start: exception.start_at,
                    end: exception.end_at,
                    display: 'background',
                    backgroundColor: 'color-mix(in srgb, var(--over) 14%, transparent)',
                    extendedProps: { exception },
                }));
            return [...shifts, ...off];
        }
        // month / week: one card per day x team x shift window
        const groups = new Map();
        for (const shift of this.visibleShifts) {
            const day = new Date(shift.start.getFullYear(), shift.start.getMonth(), shift.start.getDate());
            const key = `${day.getTime()}|${shift.team?.id ?? 'none'}|${shift.start.getHours()}|${shift.end.getHours()}`;
            if (!groups.has(key)) groups.set(key, { day, team: shift.team, start: shift.start, end: shift.end, drivers: new Set() });
            groups.get(key).drivers.add(shift.driver.id);
        }
        return [...groups.entries()].map(([key, group]) => ({
            id: `grp-${key}`,
            start: group.day,
            end: group.day,
            allDay: true,
            title: this.shiftLabel(group.start, group.end),
            backgroundColor: 'transparent',
            extendedProps: { kind: 'group', group, sort: group.start.getHours() },
        }));
    }

    /** Distinct drivers with a shift per day (key = local midnight ms). */
    @computed('visibleShifts.[]')
    get driversPerDay() {
        const map = new Map();
        for (const { start, driver } of this.visibleShifts) {
            const key = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime();
            if (!map.has(key)) map.set(key, new Set());
            map.get(key).add(driver.id);
        }
        return map;
    }

    /** Left panel summary for this week (month view) or the week shown. */
    @computed('visibleShifts.[]', 'visibleDrivers.[]', 'viewDate', 'viewRange')
    get weekSummary() {
        const anchor = this.viewRange === 'month' ? new Date() : (this.viewDate ?? new Date());
        const from = startOfWeek(anchor, { weekStartsOn: 1 });
        const to = addDays(from, 7);
        const inWeek = this.visibleShifts.filter(({ start }) => start >= from && start < to);
        const withShift = new Set(inWeek.map(({ driver }) => driver.id));
        return { shifts: inWeek.length, driversWithoutShift: this.visibleDrivers.filter((driver) => !withShift.has(driver.id)).length };
    }

    get calendarOptions() {
        const locale = this.intl.primaryLocale ?? 'en-us';
        const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long' });
        return {
            firstDay: 1,
            headerToolbar: { start: '', center: '', end: '' },
            dayMaxEvents: 2,
            eventOrder: (a, b) => (a.extendedProps?.sort ?? 0) - (b.extendedProps?.sort ?? 0),
            // "จันทร์" … "อาทิตย์" (Thai weekday names without the "วัน" prefix), full names in other languages
            dayHeaderFormat: (date) => weekday.format(date).replace(/^วัน/, ''),
            moreLinkContent: (arg) => this.intl.t('scheduler.more-shifts', { count: arg.num }),
            dayCellContent: this.renderDayCell,
            eventContent: this.renderEvent,
            datesSet: this.onDatesSet,
            slotLabelFormat: { hour: '2-digit', minute: '2-digit', hour12: false },
            slotMinTime: '00:00:00',
            slotMaxTime: '24:00:00',
            slotWidth: 56,
        };
    }

    // ── Render hooks ──────────────────────────────────────────────────────────

    /** Day number (navy circle on today via .ec-today) and, at the bottom, "คนขับ N" scheduled that day. */
    @action renderDayCell(arg) {
        const date = arg.date;
        const count = this.driversPerDay.get(new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime())?.size ?? 0;
        const line =
            this.viewRange === 'day' || !count ? '' : `<span class="sc-cal-cov" data-test-fleetcal-coverage>${escapeHtml(this.intl.t('scheduler.drivers-on-day', { count }))}</span>`;
        return { html: `<span class="sc-cal-daynum">${date.getDate()}</span>${line}` };
    }

    @action renderEvent({ event }) {
        const props = event.extendedProps ?? {};
        if (props.exception) return null;
        const team = props.kind === 'group' ? props.group.team : props.team;
        const color = team?.color ?? 0;
        if (props.kind === 'group') {
            const sub = `${team?.name ?? this.intl.t('scheduler.no-team')} · ${this.intl.t('scheduler.driver-count', { count: props.group.drivers.size })}`;
            return {
                html: `<div class="sc-shift sc-team-${color}" data-test-fleetcal-shift><b>${escapeHtml(event.title)}</b><span>${escapeHtml(sub)}</span></div>`,
            };
        }
        return {
            html: `<div class="sc-shift sc-shift--line sc-team-${color}" data-test-fleetcal-shift><b>${escapeHtml(event.title)}</b><span>${escapeHtml(props.driver?.name ?? '')}</span></div>`,
        };
    }

    // ── Data loading ──────────────────────────────────────────────────────────

    @task({ restartable: true }) *loadScheduleItems() {
        try {
            const items = yield this.store.query('schedule-item', {
                assignee_type: 'fleet-ops:driver',
                start_at_gte: this.windowStart,
                end_at_lte: this.windowEnd,
                limit: 1000,
            });
            this.scheduleItems = items.toArray();
            yield this.loadScheduleExceptions.perform();
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @task({ restartable: true }) *loadScheduleExceptions() {
        try {
            const exceptions = yield this.store.query('schedule-exception', {
                subject_type: 'fleet-ops:driver',
                start_at_gte: this.windowStart,
                end_at_lte: this.windowEnd,
                limit: 200,
            });
            this.exceptions = exceptions.toArray();
        } catch (error) {
            // Non-critical — suppress and continue without exception blocks
            this.exceptions = [];
        }
    }

    /** Teams = the fleets of the operations monitor (incl. sub-fleets), with their driver ids. Read only. */
    @task *loadTeams() {
        try {
            const response = yield this.fetch.get('fleet-ops/live/operations-monitor');
            const list = [];
            const walk = (fleets) => {
                for (const fleet of fleets ?? []) {
                    const keys = new Set();
                    for (const driver of fleet.drivers ?? []) {
                        if (typeof driver === 'string') keys.add(driver);
                        else for (const k of [driver?.id, driver?.uuid, driver?.public_id]) if (k) keys.add(k);
                    }
                    list.push({ id: fleet.uuid ?? fleet.id, name: fleet.name, driverKeys: keys, count: Number(fleet.drivers_count ?? keys.size) });
                    walk(fleet.subfleets);
                }
            };
            walk(Array.isArray(response?.fleets) ? response.fleets : (response?.fleets?.data ?? []));
            this.teams = list.filter((team) => team.id).map((team, index) => ({ ...team, color: (index % 6) + 1 }));
        } catch {
            this.teams = [];
        }
    }

    // ── Left panel ────────────────────────────────────────────────────────────

    @action toggleTeam(teamId) {
        const next = new Set(this.hiddenTeams);
        if (next.has(teamId)) next.delete(teamId);
        else next.add(teamId);
        this.hiddenTeams = next;
    }

    @task({ restartable: true }) *driverSearchTask(query) {
        yield timeout(300);
        this.driverFilter = query;
    }

    @action onDriverSearchInput(event) {
        this.driverQuery = event.target.value;
        this.driverSearchTask.perform(event.target.value);
    }

    // ── Calendar API ──────────────────────────────────────────────────────────

    @action
    setCalendarApi(calendar) {
        this.calendarApi = calendar;

        calendar.setOption('eventDidMount', (info) => {
            const { scheduleItem, driver, kind, group } = info.event.extendedProps ?? {};
            if (kind === 'group') {
                const names = this.drivers.filter((d) => group.drivers.has(d.id)).map((d) => d.name);
                info.tooltip = new Tooltip(info.el, { text: names.join(', ') });
                return;
            }
            if (!scheduleItem) return;
            const tooltip = `${driver?.name || ''}\n${format(new Date(scheduleItem.start_at), 'HH:mm')}–${format(new Date(scheduleItem.end_at), 'HH:mm')}`;
            info.tooltip = new Tooltip(info.el, { text: tooltip });
        });

        calendar.setOption('eventWillUnmount', (info) => {
            info.tooltip?.destroy();
        });
    }

    @action onDatesSet(info) {
        const changed = !this.visibleStart || !info?.start || this.visibleStart.getTime() !== info.start.getTime() || this.visibleEnd?.getTime() !== info.end?.getTime();
        this.visibleStart = info?.start ?? null;
        this.visibleEnd = info?.end ?? null;
        if (changed) this.loadScheduleItems.perform();
    }

    // ── Event handlers ────────────────────────────────────────────────────────

    /**
     * Handle clicking a shift event — opens the driver-shift edit modal.
     */
    @action
    onEventClick(info) {
        const { scheduleItem, kind, group } = info.event.extendedProps ?? {};
        if (kind === 'group') {
            this.viewDate = group.day;
            this.setViewRange('day');
            return;
        }
        if (!scheduleItem) return;

        this.modalsManager.show('modals/driver-shift', {
            title: this.intl.t('scheduler.edit-shift'),
            acceptButtonText: this.intl.t('common.save-changes'),
            acceptButtonIcon: 'save',
            item: scheduleItem,
            confirm: async (modal) => {
                modal.startLoading();
                const options = modal.getOptions();
                try {
                    scheduleItem.setProperties({
                        title: options.title,
                        start_at: options.startAt,
                        end_at: options.endAt,
                        notes: options.notes,
                    });
                    await scheduleItem.save();
                    this.notifications.success(this.intl.t('scheduler.shift-updated'));
                    await this.loadScheduleItems.perform();
                    modal.done();
                } catch (error) {
                    this.notifications.serverError(error);
                    modal.stopLoading();
                }
            },
        });
    }

    /**
     * Handle drag-and-drop rescheduling — supports cross-driver reassignment.
     */
    @action
    async onEventDrop(info) {
        const { scheduleItem } = info.event.extendedProps;
        if (!scheduleItem) {
            info.revert();
            return;
        }

        try {
            scheduleItem.setProperties({
                start_at: info.event.start.toISOString(),
                end_at: info.event.end?.toISOString() || scheduleItem.end_at,
                assignee_uuid: info.newResource?.id || scheduleItem.assignee_uuid, // newResource.id is driver.id (see calendarResources)
            });
            await scheduleItem.save();
            this.notifications.success(this.intl.t('scheduler.shift-updated'));
        } catch (error) {
            info.revert();
            this.notifications.serverError(error);
        }
    }

    // ── Shift management ──────────────────────────────────────────────────────

    /**
     * Open the Add Shift modal, optionally pre-selecting a driver.
     */
    @action
    addShiftForDriver(driver) {
        this.modalsManager.show('modals/add-driver-shift', {
            title: this.intl.t('scheduler.add-shift'),
            acceptButtonText: this.intl.t('scheduler.create-shift'),
            acceptButtonIcon: 'plus',
            drivers: this.drivers,
            selectedDriver: driver,
            confirm: async (modal) => {
                modal.startLoading();
                const options = modal.getOptions();
                const targetDriver = options.selectedDriver || driver;

                try {
                    if (options.isRecurring) {
                        // Build RRULE-based ScheduleTemplate and apply it to the driver's Schedule
                        const template = this.store.createRecord('schedule-template', {
                            name: options.templateName || `${targetDriver.name} Recurring Schedule`,
                            rrule: options.rrule,
                            start_time: options.shiftStartTime,
                            end_time: options.shiftEndTime,
                            break_start_time: options.breakStartTime || null,
                            break_end_time: options.breakEndTime || null,
                            color: options.templateColor || '#6366f1',
                        });
                        const savedTemplate = await template.save();

                        // Find or create the driver's Schedule container
                        const schedules = await this.store.query('schedule', {
                            subject_type: 'fleet-ops:driver',
                            subject_uuid: targetDriver.id,
                            limit: 1,
                        });

                        let schedule;
                        if (schedules.length > 0) {
                            schedule = schedules.firstObject;
                        } else {
                            schedule = await this.store
                                .createRecord('schedule', {
                                    subject_type: 'fleet-ops:driver',
                                    subject_uuid: targetDriver.id,
                                    name: `${targetDriver.name} Schedule`,
                                    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                                    status: 'draft',
                                })
                                .save();
                        }

                        // Apply the template — core-api materialises ScheduleItems
                        await this.fetch.post(`schedule-templates/${savedTemplate.id}/apply`, {
                            subject_type: 'fleet-ops:driver',
                            subject_uuid: targetDriver.id,
                            schedule_uuid: schedule.id,
                            effective_from: options.recurrenceStartDate || new Date().toISOString(),
                            effective_until: options.recurrenceEndDate || null,
                        });

                        this.notifications.success(this.intl.t('scheduler.recurring-schedule-created'));
                    } else {
                        // Single one-off shift
                        const scheduleItem = this.store.createRecord('schedule-item', {
                            assignee_type: 'fleet-ops:driver',
                            assignee_uuid: targetDriver.id,
                            title: options.title || null,
                            start_at: options.startAt,
                            end_at: options.endAt,
                            notes: options.notes || null,
                            status: 'scheduled',
                        });
                        await scheduleItem.save();
                        this.notifications.success(this.intl.t('scheduler.shift-created'));
                    }

                    await this.loadScheduleItems.perform();
                    modal.done();
                } catch (error) {
                    this.notifications.serverError(error);
                    modal.stopLoading();
                }
            },
        });
    }

    /**
     * Open the Add Shift modal without a pre-selected driver.
     */
    @action
    addShift() {
        this.addShiftForDriver(null);
    }

    // ── Calendar navigation ───────────────────────────────────────────────────

    @action setViewRange(range) {
        this.viewRange = range;
        this.calendarApi?.setOption('view', this.calendarView);
        this.calendarApi?.setOption('date', this.viewDate);
    }

    @action
    previousWeek() {
        this.calendarApi?.prev();
        this.viewDate = this.calendarApi?.getOption('date') ?? this.viewDate;
    }

    @action
    nextWeek() {
        this.calendarApi?.next();
        this.viewDate = this.calendarApi?.getOption('date') ?? this.viewDate;
    }

    @action
    goToToday() {
        this.viewDate = new Date();
        this.calendarApi?.setOption('date', this.viewDate);
    }
}
