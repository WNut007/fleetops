import Controller from '@ember/controller';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action, computed } from '@ember/object';
import { isNone } from '@ember/utils';
import { isValid as isValidDate } from 'date-fns';
import { later, debounce } from '@ember/runloop';
import { task } from 'ember-concurrency';
import isObject from '@fleetbase/ember-core/utils/is-object';
import isJson from '@fleetbase/ember-core/utils/is-json';
import createFullCalendarEventFromOrder from '../../../utils/create-full-calendar-event-from-order';
import createFullCalendarEventFromScheduleItem from '../../../utils/create-full-calendar-event-from-schedule-item';
import toCalendarDate from '../../../utils/to-calendar-date';
import escapeHtml from '../../../utils/escape-html';
import { loadScheduledOrders, loadUnscheduledOrders } from '../../../routes/operations/scheduler/index';

const isUnscheduled = (order) => isNone(order.scheduled_at) || !isValidDate(new Date(order.scheduled_at));

/** yyyy-mm-dd of a (company-local) calendar date — for "same day" comparisons. */
function dayKey(date) {
    const d = date instanceof Date ? date : new Date(date);
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** Driver search: name, phone, vehicle name or plate contains the query (already lower-case). */
function driverMatches(driver, q) {
    const vehicle = driver.vehicle;
    return [driver.name, driver.phone, driver.vehicle_name, vehicle?.display_name, vehicle?.plate_number, vehicle?.name]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(q));
}

// The ember-core socket service subscribes ~300 ms after listen() is called.
const SOCKET_SUBSCRIBE_SETTLE_MS = 500;

/**
 * OperationsSchedulerIndexController
 *
 * Unified order dispatch board controller.
 * All scheduling domain logic is delegated to the injected `scheduling` service.
 *
 * Calendar library: @event-calendar/core (MIT licensed).
 * This replaces FullCalendar Premium resource-timeline plugins which are
 * incompatible with Fleetbase's dual AGPL v3 / commercial license.
 *
 * Timezone handling
 * -----------------
 * @event-calendar/core has no timezone support — it reads the browser-local
 * fields of any Date and positions events at that wall-clock time (see
 * https://github.com/vkurko/calendar/issues/576).
 *
 * The solution (as recommended by the maintainer) is to convert all UTC dates
 * to "fake local" Dates whose local fields equal the company wall-clock time
 * before passing them to the calendar.  This is done via `toCalendarDate()`.
 *
 * The same conversion is applied to:
 *   - Event start/end (order events and shift background blocks)
 *   - The `now` option (current-time indicator position)
 *   - The `date` option (which day is highlighted as "today")
 *
 * When the user drops or drags an event, the calendar returns a Date whose
 * local fields equal the visible wall-clock time.  `_reinterpretDateInTimezone`
 * converts that back to a true UTC instant for the API.
 *
 * Data flow:
 *   Route -> store.query() -> Ember Data store
 *   Controller computed getters -> store.peekAll() -> reactive UI
 *   Socket service -> store.pushPayload() -> reactive UI (no page refresh)
 *
 * External drag-and-drop:
 *   Sidebar cards use native HTML5 draggable="true".
 *   onSidebarDragStart stores the dragged order reference.
 *   onCalendarDrop uses calendar.dateFromPoint(x, y) to resolve the target
 *   date and resource, then delegates to SchedulingService.assignOrder().
 */
export default class OperationsSchedulerIndexController extends Controller {
    @service scheduling;
    @service socket;
    @service store;
    @service notifications;
    @service modalsManager;
    @service currentUser;
    @service intl;
    @service fetch;

    // UI State
    @tracked calendar = null;
    @tracked viewDate = new Date();
    @tracked viewRange = 'day';
    @tracked searchQuery = '';
    @tracked activeFilters = [];
    @tracked selectedOrderIds = new Set();
    @tracked drivers = [];
    @tracked sidebarCollapsed = false;
    /** Driver search above the driver column (cc-review-1 §3): input value and the debounced filter it applies. */
    @tracked driverQuery = '';
    @tracked driverFilter = '';
    /** Visible range reported by the calendar (datesSet); drives the toolbar range label and the per-day load. */
    @tracked visibleStart = null;
    @tracked visibleEnd = null;

    /**
     * The "not scheduled" list is paged by the API: the ids it has returned, in order, how many there are in all
     * (for the current search) and the last page loaded.
     */
    @tracked unscheduledIds = [];
    @tracked unscheduledServerTotal = 0;
    @tracked unscheduledPage = 1;
    /** Ids of the scheduled orders loaded for a visible range: one of them that loses its schedule joins the list. */
    @tracked scheduledIds = [];
    /** Ranges already loaded ("start:end" in ms), so going back to a day asks for nothing. */
    _loadedRanges = new Set();

    // Holds the order being dragged from the sidebar so onCalendarDrop can access it.
    _draggedOrder = null;

    // Revision counter — incremented after every successful save so that
    // @computed('_orderRevision') getters recompute even when Ember Data's
    // @each tracking misses a deep attribute change on an existing record.
    @tracked _orderRevision = 0;

    // -------------------------------------------------------------------------
    // Reactive Computed Getters
    // -------------------------------------------------------------------------

    @computed('_orderRevision', 'store')
    get allActiveOrders() {
        // The orders loaded so far with an active status: the visible range is loaded when it is
        // shown (loadVisibleRange) and the calendar renders only what falls in it.
        const statuses = ['created', 'dispatched', 'active'];
        return this.store.peekAll('order').filter((order) => statuses.includes(order.status));
    }

    @computed('allActiveOrders.@each.scheduled_at', 'searchQuery', 'searchQuery.length', 'activeFilters.[]', 'unscheduledIds.[]', 'scheduledIds.[]')
    get unscheduledOrders() {
        const listed = new Set(this.unscheduledIds);
        let orders = this.allActiveOrders.filter(isUnscheduled);
        if (this.searchQuery) {
            // the API answered the search; the order it matched is in the list it returned
            orders = orders.filter((o) => listed.has(o.id));
        }
        this.activeFilters.forEach((filter) => {
            if (filter.type === 'type') orders = orders.filter((o) => o.type === filter.value);
            if (filter.type === 'priority') orders = orders.filter((o) => o.priority === filter.value);
        });
        return orders;
    }

    /** Orders without a schedule, on the server: the API's total, moved by what was scheduled or unscheduled here since. */
    @computed('allActiveOrders.@each.scheduled_at', 'unscheduledIds.[]', 'scheduledIds.[]', 'unscheduledServerTotal', 'searchQuery')
    get unscheduledTotal() {
        const listed = new Set(this.unscheduledIds);
        const scheduled = new Set(this.scheduledIds);
        let total = this.unscheduledServerTotal;
        this.allActiveOrders.forEach((order) => {
            if (listed.has(order.id) && !isUnscheduled(order)) total -= 1;
            if (!this.searchQuery && scheduled.has(order.id) && !listed.has(order.id) && isUnscheduled(order)) total += 1;
        });
        return Math.max(total, 0);
    }

    get hasMoreUnscheduled() {
        return this.unscheduledIds.length < this.unscheduledServerTotal;
    }

    @computed('allActiveOrders.@each.{scheduled_at,driver_assigned_uuid,status}', 'currentUser.company.timezone', 'companyTimezone')
    get calendarEvents() {
        const tz = this.companyTimezone;
        // the job block draws its own tint and status bar (.sc-job); the calendar's event box stays transparent
        return this.allActiveOrders
            .filter((o) => !isNone(o.scheduled_at) && isValidDate(new Date(o.scheduled_at)))
            .map((o) => ({ ...createFullCalendarEventFromOrder(o, tz), backgroundColor: 'transparent', borderColor: 'transparent', textColor: 'inherit' }));
    }

    /**
     * The day the "งาน/วัน" load counts: the shown day in day view, otherwise today (company time).
     * Before cc-review-1 the count was every scheduled order ever, so "2/10" could show with no job on screen.
     */
    get loadDay() {
        const tz = this.companyTimezone;
        const day = this.viewRange === 'day' && this.visibleStart ? this.visibleStart : toCalendarDate(new Date(), tz);
        return dayKey(day);
    }

    @computed('drivers.[]', 'allActiveOrders.@each.{scheduled_at,driver_assigned_uuid}', 'driverFilter', 'loadDay', 'companyTimezone')
    get calendarResources() {
        const tz = this.companyTimezone;
        const day = this.loadDay;
        const q = (this.driverFilter ?? '').trim().toLowerCase();
        const drivers = q ? this.drivers.filter((driver) => driverMatches(driver, q)) : this.drivers;
        return drivers.map((driver) => {
            const assignedCount = this.allActiveOrders.filter(
                (o) =>
                    o.driver_assigned_uuid === driver.id && !isNone(o.scheduled_at) && isValidDate(new Date(o.scheduled_at)) && dayKey(toCalendarDate(new Date(o.scheduled_at), tz)) === day
            ).length;
            const maxCapacity = driver.max_daily_orders ?? 10;
            const pct = Math.round((assignedCount / maxCapacity) * 100);
            return {
                id: driver.id,
                title: driver.name,
                extendedProps: {
                    driver,
                    workload: { assigned: assignedCount, capacity: maxCapacity, percentage: Math.min(pct, 100) },
                },
            };
        });
    }

    @computed('drivers.@each.currentShift', 'currentUser.company.timezone', 'companyTimezone')
    get backgroundEvents() {
        const tz = this.companyTimezone;
        const events = [];
        this.drivers.forEach((driver) => {
            const shift = driver.currentShift;
            if (shift) {
                events.push(
                    createFullCalendarEventFromScheduleItem(shift, driver, tz, {
                        display: 'background',
                        backgroundColor: 'color-mix(in srgb, var(--accent) 8%, transparent)',
                        borderColor: 'color-mix(in srgb, var(--accent) 25%, transparent)',
                    })
                );
            }
        });
        return events;
    }

    @computed('calendarEvents.[]', 'backgroundEvents.[]')
    get allCalendarEvents() {
        return [...this.calendarEvents, ...this.backgroundEvents];
    }

    /**
     * The view name string passed to EventCalendar's @view arg.
     * @event-calendar/core uses 'resourceTimelineDay' / 'resourceTimelineWeek'
     * identical to FullCalendar's naming convention.
     */
    get currentCalendarView() {
        const viewMap = { day: 'resourceTimelineDay', week: 'resourceTimelineWeek' };
        return viewMap[this.viewRange] ?? 'resourceTimelineDay';
    }

    /**
     * Minimal header toolbar — only the date title is shown.
     * Navigation (prev/next/today) and view-range buttons are already
     * provided by the section header above the calendar, so we suppress
     * the duplicates here.
     */
    get calendarHeaderToolbar() {
        // cc-review-1 §3: the page toolbar shows the range ("6–12 ธ.ค. 2026"); the calendar keeps no header of its own.
        return { start: '', center: '', end: '' };
    }

    /** "6–12 ธ.ค. 2026" / "7 ธ.ค. 2026" in the UI language, Gregorian (C.E.) years. */
    get rangeLabel() {
        const start = this.visibleStart;
        if (!start) return '';
        const locale = this.intl.primaryLocale ?? 'en-us';
        const fmt = new Intl.DateTimeFormat(locale, { calendar: 'gregory', day: 'numeric', month: 'short', year: 'numeric' });
        if (this.viewRange === 'day' || !this.visibleEnd) return fmt.format(start);
        const last = new Date(this.visibleEnd.getTime() - 1);
        return typeof fmt.formatRange === 'function' ? fmt.formatRange(start, last) : `${fmt.format(start)} – ${fmt.format(last)}`;
    }

    /**
     * Returns the IANA timezone string for the current organisation.
     * Falls back to the browser's local timezone when the company record has
     * not yet loaded or has no timezone set.
     *
     * @returns {string}  e.g. 'Asia/Singapore', 'America/New_York'
     */
    get companyTimezone() {
        return this.currentUser?.company?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    }

    /**
     * Options passed to the EventCalendar @options arg.
     * These control display formatting only — timezone conversion is handled
     * by toCalendarDate() before events reach the calendar.
     *
     * @returns {object}
     */
    @computed('currentUser.company.timezone', 'onDatesSet', 'onEventDidMount')
    get calendarOptions() {
        return {
            slotLabelFormat: { hour: '2-digit', minute: '2-digit', hour12: false },
            eventTimeFormat: { hour: '2-digit', minute: '2-digit', hour12: false },
            dayHeaderFormat: { weekday: 'short', month: 'numeric', day: 'numeric' },
            datesSet: this.onDatesSet,
            eventDidMount: this.onEventDidMount,
        };
    }

    /**
     * The current moment expressed as a "fake local" Date in the company
     * timezone.  Passed to the calendar as the `now` option so that the
     * current-time indicator appears at the correct position on the timeline.
     *
     * @returns {Date}
     */
    @computed('currentUser.company.timezone', 'companyTimezone')
    get calendarNow() {
        return toCalendarDate(new Date(), this.companyTimezone);
    }

    /** Full 24-hour day visible on the timeline. */
    get calendarSlotMinTime() {
        return '00:00:00';
    }

    get calendarSlotMaxTime() {
        return '24:00:00';
    }

    // -------------------------------------------------------------------------
    // EventCalendar Render Hooks
    // -------------------------------------------------------------------------

    /**
     * Renders the resource label cell for each driver row.
     * Returns an HTML string that EventCalendar injects into the label cell.
     * Shows the driver name and the load (capacity style D).
     */
    @action renderResourceLabel({ resource }) {
        const { driver, workload } = resource.extendedProps ?? {};
        if (!driver) return resource.title ?? '';
        // Load style D (docs/cc-9b-layout-c.md): the whole cell is the meter — a faint fill from the left (width = load),
        // a 3px solid left bar, the name left and the count right. Capacity comes from the driver setting.
        const { assigned = 0, capacity = 10 } = workload ?? {};
        const ratio = capacity > 0 ? assigned / capacity : 0;
        const level = assigned === 0 ? 'idle' : ratio >= 1 ? 'over' : ratio >= 0.8 ? 'high' : 'ok';
        const fill = Math.min(100, Math.round(ratio * 100));
        const free = Math.max(0, capacity - assigned);
        const tip = this.intl.t('scheduler.load-tooltip', { name: driver.name ?? '', assigned, capacity, free });
        return {
            html: `<div class="sc-load-cell sc-load--${level}" style="--sc-load:${fill}%" title="${escapeHtml(tip)}" data-sc-tooltip="${escapeHtml(tip)}">
                <span class="sc-load-name">${escapeHtml(driver.name)}</span>
                <span class="sc-load-count"><b>${assigned}</b><small>/${capacity}</small></span>
            </div>`,
        };
    }

    /**
     * Renders the event tile content inside the timeline.
     * Returns an HTML string for order events; shift background events render
     * with no custom content (EventCalendar handles background display natively).
     * Shows: tracking number, status badge, driver name, scheduled time, destination.
     */
    @action renderEventContent({ event }) {
        if (event.display === 'background') return null;
        // cc-review-1 §3 job block: order id + destination, light tint with a left bar coloured by status (CSS .sc-job)
        const { order, status } = event.extendedProps ?? {};
        const id = event.title ?? order?.tracking ?? order?.public_id ?? '';
        const destination = order?.dropoffName || order?.get?.('dropoffName') || order?.pickupName || order?.get?.('pickupName') || '';
        const statusKey = `order-status.${status}`;
        const statusLabel = status && this.intl.exists(statusKey) ? this.intl.t(statusKey) : '';
        const tip = [id, statusLabel, destination].filter(Boolean).join(' · ');
        return {
            html: `<div class="sc-job sc-job--${escapeHtml(status ?? 'none')}" title="${escapeHtml(tip)}" data-test-sched-job>
                <span class="sc-job-id">${escapeHtml(id)}</span>
                ${destination ? `<span class="sc-job-dest">${escapeHtml(destination)}</span>` : ''}
            </div>`,
        };
    }

    // -------------------------------------------------------------------------
    // Sidebar Selection
    // -------------------------------------------------------------------------

    get selectedOrders() {
        return this.unscheduledOrders.filter((o) => this.selectedOrderIds.has(o.id));
    }

    get hasSelection() {
        return this.selectedOrderIds.size > 0;
    }

    @action isOrderSelected(orderId) {
        return this.selectedOrderIds.has(orderId);
    }

    @action toggleOrderSelection(orderId) {
        const next = new Set(this.selectedOrderIds);
        next.has(orderId) ? next.delete(orderId) : next.add(orderId);
        this.selectedOrderIds = next;
    }

    @action selectAllOrders() {
        this.selectedOrderIds = new Set(this.unscheduledOrders.map((o) => o.id));
    }

    @action clearSelection() {
        this.selectedOrderIds = new Set();
    }

    // -------------------------------------------------------------------------
    // Debounced Sidebar Search
    // -------------------------------------------------------------------------

    @task({ restartable: true })
    *searchTask(query) {
        yield new Promise((resolve) => setTimeout(resolve, 300));
        const search = String(query ?? '');
        const result = yield loadUnscheduledOrders(this.store, { query: search.trim() });
        this.searchQuery = search;
        this.showUnscheduled(result);
    }

    /** The next page of the "not scheduled" list. */
    @task({ drop: true })
    *loadMoreUnscheduled() {
        const page = this.unscheduledPage + 1;
        const { orders, total } = yield loadUnscheduledOrders(this.store, { page, query: this.searchQuery.trim() });
        this.unscheduledIds = [...new Set([...this.unscheduledIds, ...orders.map((o) => o.id)])];
        this.unscheduledServerTotal = total;
        this.unscheduledPage = page;
        this._orderRevision += 1;
    }

    showUnscheduled({ orders, total }) {
        this.unscheduledIds = orders.map((o) => o.id);
        this.unscheduledServerTotal = total;
        this.unscheduledPage = 1;
        this._orderRevision += 1;
    }

    // -------------------------------------------------------------------------
    // Loading the visible range
    // -------------------------------------------------------------------------

    /** Today in company time as true instants: { start, end } (end not included). */
    todayRange() {
        const start = toCalendarDate(new Date(), this.companyTimezone);
        start.setHours(0, 0, 0, 0);
        const end = new Date(start);
        end.setDate(end.getDate() + 1);
        return { start: this._reinterpretDateInTimezone(start, this.companyTimezone), end: this._reinterpretDateInTimezone(end, this.companyTimezone) };
    }

    /** Entering the board: today, day view, with the orders the route loaded for it. */
    openOnToday({ scheduled, unscheduled, start, end }) {
        this.viewRange = 'day';
        this.viewDate = toCalendarDate(new Date(), this.companyTimezone);
        this.searchQuery = '';
        this._loadedRanges = new Set([`${start.getTime()}:${end.getTime()}`]);
        this.scheduledIds = scheduled.map((o) => o.id);
        this.showUnscheduled(unscheduled);
    }

    /** The jobs of the range on screen, once per range. The last range asked for wins. */
    @task({ restartable: true })
    *loadVisibleRange(calendarStart, calendarEnd) {
        const start = this._reinterpretDateInTimezone(calendarStart, this.companyTimezone);
        const end = this._reinterpretDateInTimezone(calendarEnd, this.companyTimezone);
        const key = `${start.getTime()}:${end.getTime()}`;
        if (this._loadedRanges.has(key)) return;

        try {
            const orders = yield loadScheduledOrders(this.store, start, end);
            this._loadedRanges.add(key);
            this.scheduledIds = [...new Set([...this.scheduledIds, ...orders.map((o) => o.id)])];
            this._orderRevision += 1;
        } catch (error) {
            this.notifications.serverError(error);
        }
    }

    @action onSearchInput(event) {
        this.searchTask.perform(event.target.value);
    }

    @action clearSearch() {
        this.searchTask.perform('');
    }

    @task({ restartable: true })
    *driverSearchTask(query) {
        yield new Promise((resolve) => setTimeout(resolve, 300));
        this.driverFilter = query;
    }

    @action onDriverSearchInput(event) {
        this.driverQuery = event.target.value;
        this.driverSearchTask.perform(event.target.value);
    }

    /** EventCalendar datesSet: remember the visible range, then bring the first job (or working hours) into view. */
    @action onDatesSet(info) {
        this.visibleStart = info?.start ?? null;
        this.visibleEnd = info?.end ?? null;
        this._scrolledToJobFor = null;
        if (this.visibleStart && this.visibleEnd) {
            this.loadVisibleRange.perform(this.visibleStart, this.visibleEnd);
        }
        this.scrollToFirstJob();
    }

    /** Jobs often arrive after datesSet: scroll once per range when the first ones mount (not on later live updates). */
    @action onEventDidMount() {
        if (this._scrolledToJobFor === this.rangeKey) return;
        debounce(this, this.scrollToFirstJob, 150);
    }

    get rangeKey() {
        return `${this.viewRange}:${this.visibleStart?.getTime?.() ?? ''}`;
    }

    /**
     * cc-review-1 §3: the timeline is 24 h x 7 days wide, so jobs used to sit far off-screen (only 06:00-11:00 of the
     * first day showed). After a range change or load, scroll the timeline to the earliest job in range (one slot
     * before it, and its row into view); with no job in range, to 06:00 today (or of the first day shown).
     */
    scrollToFirstJob() {
        later(
            this,
            () => {
                const main = document.querySelector('#fleet-ops-scheduler-timeline .ec-main');
                if (!main) return;
                const box = main.getBoundingClientRect();
                const sidebar = main.querySelector('.ec-sidebar');
                const sidebarWidth = sidebar ? sidebar.getBoundingClientRect().width : 0;
                const jobs = [...main.querySelectorAll('.ec-event:not(.ec-bg-event)')];
                const slotWidth = 80;
                if (jobs.length) {
                    const at = (el) => {
                        const r = el.getBoundingClientRect();
                        return { left: r.left - box.left + main.scrollLeft - sidebarWidth, top: r.top - box.top + main.scrollTop };
                    };
                    const first = jobs.map(at).sort((a, b) => a.left - b.left)[0];
                    main.scrollTo({ left: Math.max(0, first.left - slotWidth), top: Math.max(0, first.top - 60) });
                    this._scrolledToJobFor = this.rangeKey;
                    return;
                }
                // no job in range: 06:00 of today when today is shown, else of the first day
                const start = this.visibleStart;
                const end = this.visibleEnd;
                const today = toCalendarDate(new Date(), this.companyTimezone);
                const dayIndex = start && end && today >= start && today < end ? Math.floor((today - start) / 86400000) : 0;
                const perHour = main.scrollWidth > 0 && start && end ? (main.scrollWidth - sidebarWidth) / ((end - start) / 3600000) : slotWidth * 2;
                main.scrollTo({ left: Math.max(0, (dayIndex * 24 + 6) * perHour), top: 0 });
            },
            120
        );
    }

    // -------------------------------------------------------------------------
    // EventCalendar Lifecycle
    // -------------------------------------------------------------------------

    /**
     * Receives the EventCalendar instance once it is mounted.
     * The instance exposes: setOption(), getOption(), prev(), next(),
     * getEventById(), removeEventById(), updateEvent(), dateFromPoint().
     */
    @action setCalendarApi(calendar) {
        this.calendar = calendar;
    }

    // -------------------------------------------------------------------------
    // Drag-and-Drop: External Drop from Sidebar (native HTML5)
    // -------------------------------------------------------------------------

    /**
     * Called on dragstart for each sidebar order card.
     * Stores the order reference so onCalendarDrop can retrieve it.
     */
    @action onSidebarDragStart(order, event) {
        this._draggedOrder = order;
        // Set a minimal dataTransfer payload as a fallback identifier.
        event.dataTransfer.setData('text/plain', order.id);
        event.dataTransfer.effectAllowed = 'move';
    }

    /**
     * Prevents the browser's default "no drop" behaviour so the drop event fires.
     * Also sets a data attribute on the timeline container to trigger the CSS
     * drag-over highlight, and moves a thin cursor line to the exact drop column.
     */
    @action onCalendarDragOver(event) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const el = document.getElementById('fleet-ops-scheduler-timeline');
        if (!el) return;
        el.dataset.draggingOver = 'true';
        // Move the drop-cursor indicator to the current pointer X position.
        const ecMain = el.querySelector('.ec-main');
        if (ecMain) {
            let cursor = ecMain.querySelector('.ec-drop-cursor');
            if (!cursor) {
                cursor = document.createElement('div');
                cursor.className = 'ec-drop-cursor';
                ecMain.style.position = 'relative';
                ecMain.appendChild(cursor);
            }
            const rect = ecMain.getBoundingClientRect();
            const scrollLeft = ecMain.scrollLeft;
            cursor.style.left = event.clientX - rect.left + scrollLeft + 'px';
        }
    }

    /**
     * Clears the drag-over highlight and removes the cursor indicator when the
     * pointer genuinely exits the timeline container (not just moves to a child).
     */
    @action onCalendarDragLeave(event) {
        const el = document.getElementById('fleet-ops-scheduler-timeline');
        if (el && !el.contains(event.relatedTarget)) {
            delete el.dataset.draggingOver;
            const cursor = el.querySelector('.ec-drop-cursor');
            if (cursor) cursor.remove();
        }
    }

    /**
     * Handles a sidebar card being dropped onto the EventCalendar timeline.
     * Uses calendar.dateFromPoint(x, y) to resolve the target date and resource
     * from the drop coordinates — this is the @event-calendar/core equivalent
     * of FullCalendar's onDrop / eventReceive callback.
     *
     * dateFromPoint() returns a Date whose LOCAL fields equal the wall-clock
     * time the user sees on screen (because the calendar stored the "fake local"
     * dates we passed in, and returns them the same way).  We reinterpret those
     * local fields as a true UTC instant using the company timezone.
     */
    @action async onCalendarDrop(event) {
        event.preventDefault();
        // Clear the drag-over highlight and cursor indicator.
        const timelineEl = document.getElementById('fleet-ops-scheduler-timeline');
        if (timelineEl) {
            delete timelineEl.dataset.draggingOver;
            const cursor = timelineEl.querySelector('.ec-drop-cursor');
            if (cursor) cursor.remove();
        }
        const order = this._draggedOrder;
        this._draggedOrder = null;
        if (!order || !this.calendar) return;

        // Preserve scroll position so the drop doesn't reset the timeline view.
        const ecMain = timelineEl?.querySelector('.ec-main');
        const savedScrollLeft = ecMain ? ecMain.scrollLeft : 0;
        const savedScrollTop = ecMain ? ecMain.scrollTop : 0;

        // Resolve drop position to a date + resource using EventCalendar's API.
        const dropInfo = this.calendar.dateFromPoint(event.clientX, event.clientY);
        if (!dropInfo) return;
        const { date, resource } = dropInfo;
        const driverId = resource?.id ?? null;

        // dateFromPoint() returns a Date whose local fields equal the wall-clock
        // time visible on screen.  Convert to a true UTC instant for the API.
        const scheduledAt = date ? this._reinterpretDateInTimezone(date, this.companyTimezone) : new Date();

        const result = await this.scheduling.assignOrder(order, driverId, scheduledAt);

        // Bump the revision counter so allActiveOrders / unscheduledOrders
        // recompute immediately — this removes the order from the sidebar.
        if (!result.error) {
            this._orderRevision += 1;
        }

        // Restore scroll position after the calendar re-renders.
        if (ecMain) {
            requestAnimationFrame(() => {
                ecMain.scrollLeft = savedScrollLeft;
                ecMain.scrollTop = savedScrollTop;
            });
        }

        if (result.hasConflict) {
            this._showConflictModal(order, driverId, scheduledAt, result.conflicts);
        }
    }

    // -------------------------------------------------------------------------
    // Drag-and-Drop: Reschedule Existing Event (internal timeline drag)
    // -------------------------------------------------------------------------

    /**
     * Handles an existing calendar event being dragged to a new time/resource.
     * @event-calendar/core eventDrop info shape:
     *   { event, oldEvent, oldResource, newResource, delta, revert, jsEvent, view }
     * event.resourceIds[0] replaces FullCalendar's event.getResources()[0]?.id
     */
    @action async rescheduleEventFromDrag(info) {
        const { event, revert } = info;
        const { start, end, extendedProps } = event;
        const tz = this.companyTimezone;
        if (extendedProps?.scheduleItem) {
            // Shift block drag — update the ScheduleItem record directly.
            const scheduleItem = extendedProps.scheduleItem;
            const newResourceId = event.resourceIds?.[0];
            try {
                scheduleItem.set('start_at', this._reinterpretDateInTimezone(start, tz));
                scheduleItem.set('end_at', this._reinterpretDateInTimezone(end ?? start, tz));
                if (newResourceId) scheduleItem.set('assignee_uuid', newResourceId);
                await scheduleItem.save();
                this.notifications.success(this.intl.t('scheduler.shift-updated'));
            } catch (error) {
                this.notifications.serverError(error);
                revert();
            }
            return;
        }
        // Order event drag — delegate to SchedulingService.
        const order = this.store.peekRecord('order', event.id);
        if (!order) return;
        const newDriverId = event.resourceIds?.[0] ?? order.driver_assigned_uuid;
        const result = await this.scheduling.assignOrder(order, newDriverId, this._reinterpretDateInTimezone(start, tz));
        const tzStart = this._reinterpretDateInTimezone(start, tz);
        if (result.hasConflict) {
            revert();
            this._showConflictModal(order, newDriverId, tzStart, result.conflicts);
        } else if (result.error) {
            revert();
        } else {
            this._orderRevision += 1;
        }
    }

    // -------------------------------------------------------------------------
    // Event Click
    // -------------------------------------------------------------------------

    /**
     * @event-calendar/core eventClick info shape: { event, el, jsEvent, view }
     * Identical to FullCalendar — no changes needed to the info object access.
     */
    @action viewOrderAsEvent(info) {
        const { event } = info;
        if (event.extendedProps?.scheduleItem) return this._viewShiftEvent(event);
        const order = this.store.peekRecord('order', event.id);
        if (order) this.viewEvent(order);
    }

    @action viewEvent(order) {
        this.modalsManager.show('modals/order-event', {
            title: this.intl.t('scheduler.scheduling-for', { orderId: order.tracking ?? order.public_id }),
            // the modal draws its own footer (unschedule left, ยกเลิก + บันทึก right)
            hideFooterActions: true,
            modalFooterClass: 'hidden',
            modalBodyClass: 'sc-order-event-body',
            order,
            reschedule: (date) => {
                if (date && typeof date.toDate === 'function') date = date.toDate();
                order.set('scheduled_at', date);
            },
            // asked inline first (Modals::OrderEvent), then the modal closes
            unschedule: async () => {
                await this.scheduling.unscheduleOrder(order);
            },
            confirm: async (modalsManager, done) => {
                modalsManager.startLoading();
                if (!order.get('hasDirtyAttributes')) return done();
                try {
                    await order.save();
                    if (order.scheduled_at) {
                        this.notifications.success(this.intl.t('scheduler.success-message', { orderId: order.public_id, orderAt: order.scheduledAt }));
                    } else {
                        this.notifications.info(this.intl.t('scheduler.info-message', { orderId: order.public_id }));
                    }
                    done();
                } catch (error) {
                    this.notifications.serverError(error);
                    modalsManager.stopLoading();
                }
            },
        });
    }

    _viewShiftEvent(event) {
        const { scheduleItem, driver } = event.extendedProps;
        this.modalsManager.show('modals/driver-shift', {
            title: driver ? `${driver.name} — ${this.intl.t('scheduler.shift')}` : this.intl.t('scheduler.shift'),
            scheduleItem,
            driver,
            confirm: async (modalsManager, done) => {
                modalsManager.startLoading();
                try {
                    await scheduleItem.save();
                    this.notifications.success(this.intl.t('scheduler.shift-updated'));
                    done();
                } catch (error) {
                    this.notifications.serverError(error);
                    modalsManager.stopLoading();
                }
            },
            delete: async (modalsManager, done) => {
                modalsManager.startLoading();
                try {
                    await scheduleItem.destroyRecord();
                    this.notifications.success(this.intl.t('scheduler.shift-deleted'));
                    done();
                } catch (error) {
                    this.notifications.serverError(error);
                    modalsManager.stopLoading();
                }
            },
        });
    }

    // -------------------------------------------------------------------------
    // Add Driver Shift
    // -------------------------------------------------------------------------

    @action addDriverShift() {
        this.modalsManager.show('modals/add-driver-shift', {
            title: this.intl.t('scheduler.add-shift'),
            acceptButtonText: this.intl.t('scheduler.create-shift'),
            acceptButtonIcon: 'plus',
            drivers: this.drivers,
            confirm: async (modalsManager, done) => {
                modalsManager.startLoading();
                const options = modalsManager.getOptions();
                const targetDriver = options.selectedDriver;
                try {
                    if (options.isRecurring) {
                        const template = this.store.createRecord('schedule-template', {
                            name: options.templateName || `${targetDriver?.name} Recurring Schedule`,
                            rrule: options.rrule,
                            start_time: options.shiftStartTime,
                            end_time: options.shiftEndTime,
                            break_start_time: options.breakStartTime || null,
                            break_end_time: options.breakEndTime || null,
                            color: options.templateColor || '#6366f1',
                        });
                        const savedTemplate = await template.save();
                        const schedules = await this.store.query('schedule', { subject_type: 'driver', subject_uuid: targetDriver.id, limit: 1 });
                        let schedule;
                        if (schedules.length > 0) {
                            schedule = schedules.firstObject;
                        } else {
                            schedule = await this.store
                                .createRecord('schedule', {
                                    subject_type: 'driver',
                                    subject_uuid: targetDriver.id,
                                    name: `${targetDriver.name} Schedule`,
                                    timezone: this.companyTimezone,
                                    status: 'draft',
                                })
                                .save();
                        }
                        await this.fetch.post(`schedule-templates/${savedTemplate.id}/apply`, {
                            subject_type: 'driver',
                            subject_uuid: targetDriver.id,
                            schedule_uuid: schedule.id,
                            effective_from: options.recurrenceStartDate || new Date().toISOString(),
                            effective_until: options.recurrenceEndDate || null,
                        });
                        this.notifications.success(this.intl.t('scheduler.recurring-schedule-created'));
                    } else {
                        const scheduleItem = this.store.createRecord('schedule-item', {
                            assignee_type: 'driver',
                            assignee_uuid: targetDriver?.id,
                            title: options.title || null,
                            start_at: options.startAt,
                            end_at: options.endAt,
                            notes: options.notes || null,
                            status: 'scheduled',
                        });
                        await scheduleItem.save();
                        this.notifications.success(this.intl.t('scheduler.shift-created'));
                    }
                    done();
                } catch (error) {
                    this.notifications.serverError(error);
                    modalsManager.stopLoading();
                }
            },
        });
    }

    // -------------------------------------------------------------------------
    // Bulk Operations
    // -------------------------------------------------------------------------

    @action openBulkAssignModal() {
        if (!this.hasSelection) return;
        const orders = this.selectedOrders;
        this.modalsManager.show('modals/bulk-assign-orders', {
            title: this.intl.t('scheduler.bulk-assign-title', { count: orders.length }),
            orders,
            drivers: this.drivers,
            confirm: async (modalsManager, done) => {
                modalsManager.startLoading();
                const { driver, date } = modalsManager.getOptions();
                try {
                    await this.scheduling.bulkAssign(orders, driver.id, date);
                    this.clearSelection();
                    this.notifications.success(this.intl.t('scheduler.bulk-assign-success', { count: orders.length }));
                    done();
                } catch (error) {
                    this.notifications.serverError(error);
                    modalsManager.stopLoading();
                }
            },
        });
    }

    // -------------------------------------------------------------------------
    // Conflict Resolution
    // -------------------------------------------------------------------------

    _showConflictModal(order, driverId, scheduledAt, conflicts) {
        const driver = this.store.peekRecord('driver', driverId);
        this.modalsManager.show('modals/scheduling-conflict', {
            title: this.intl.t('scheduler.conflict-title'),
            order,
            driver,
            conflicts,
            scheduledAt,
            assignAnyway: async (modalsManager, done) => {
                modalsManager.startLoading();
                await this.scheduling.assignOrder(order, driverId, scheduledAt, { skipConflictCheck: true });
                done();
            },
            autoAdjust: async (modalsManager, done) => {
                modalsManager.startLoading();
                const bestFit = await this.scheduling.findBestFit(driverId, order);
                await this.scheduling.assignOrder(order, driverId, bestFit, { skipConflictCheck: true });
                done();
            },
        });
    }

    // -------------------------------------------------------------------------
    // Undo / Redo
    // -------------------------------------------------------------------------

    @action undo() {
        return this.scheduling.undo();
    }

    @action redo() {
        return this.scheduling.redo();
    }

    // -------------------------------------------------------------------------
    // Real-Time Socket Subscriptions
    // -------------------------------------------------------------------------

    // Names of the socket channels this board opened, so teardown closes only those
    // and leaves every other subscription (chat, notifications, ...) alone.
    _socketChannelNames = new Set();

    @action async subscribeToRealTimeUpdates() {
        const drivers = this.drivers ?? [];
        await Promise.all(
            drivers.map((driver) => {
                if (!driver?.id) return;
                const channelName = `driver.${driver.id}`;
                if (this._socketChannelNames.has(channelName)) return;
                this._socketChannelNames.add(channelName);
                return this.socket.listen(channelName, (payload) => this._handleDriverSocketEvent(payload));
            })
        );
    }

    @action unsubscribeFromRealTimeUpdates() {
        const names = this._socketChannelNames;
        this._socketChannelNames = new Set();
        if (!this.socket || names.size === 0) return;

        if (typeof this.socket.closeChannel === 'function') {
            names.forEach((name) => this.socket.closeChannel(name));
            return;
        }

        const remaining = this._closeOpenedChannels(names);
        if (remaining.size === 0) return;

        // The socket service subscribes after a short delay, so a channel requested just before
        // teardown may not exist yet: sweep once more after that delay.
        later(this, () => this._closeOpenedChannels(remaining), SOCKET_SUBSCRIBE_SETTLE_MS);
    }

    /**
     * Close the socket's channels with the given names, except any the board has opened again
     * since. Returns the names that had no channel yet.
     */
    _closeOpenedChannels(names) {
        const remaining = new Set([...names].filter((name) => !this._socketChannelNames.has(name)));
        const channels = Array.isArray(this.socket.channels) ? this.socket.channels : [];
        for (const channel of channels) {
            if (!names.has(channel?.name) || this._socketChannelNames.has(channel.name)) continue;
            remaining.delete(channel.name);
            channel.close();
        }

        return remaining;
    }

    _handleDriverSocketEvent({ event, data } = {}) {
        if (!data?.id) return;
        if (event === 'driver.location_changed') return;
        try {
            this.store.pushPayload('driver', { driver: data });
        } catch {
            /* ignore */
        }
    }

    // -------------------------------------------------------------------------
    // View Navigation
    // -------------------------------------------------------------------------

    /**
     * Navigation uses EventCalendar's setOption/getOption API:
     *   calendar.setOption('date', newDate)  replaces calendar.today() / gotoDate()
     *   calendar.getOption('date')           replaces calendar.getDate()
     *   calendar.setOption('view', viewName) replaces calendar.changeView()
     *   calendar.prev() / calendar.next()    are identical in both libraries
     */
    @action goToToday() {
        // Use the company-local "today" so the calendar highlights the correct day.
        this.viewDate = toCalendarDate(new Date(), this.companyTimezone);
        this.calendar?.setOption('date', this.viewDate);
    }

    @action goToPrev() {
        this.calendar?.prev();
        const d = this.calendar?.getOption('date');
        if (d) this.viewDate = d;
    }

    @action goToNext() {
        this.calendar?.next();
        const d = this.calendar?.getOption('date');
        if (d) this.viewDate = d;
    }

    @action setViewRange(range) {
        this.viewRange = range;
        // currentCalendarView getter returns the correct view name string.
        // EventCalendar re-renders reactively when @view arg changes, but we
        // also call setOption for immediate imperative update if needed.
        this.calendar?.setOption('view', this.currentCalendarView);
    }

    // -------------------------------------------------------------------------
    // Legacy helpers (adapted for @event-calendar/core API)
    // -------------------------------------------------------------------------

    /**
     * Removes an event from the calendar by ID.
     * @event-calendar/core uses removeEventById(id) instead of event.remove().
     */
    removeEvent(event) {
        if (isObject(event) && typeof event.id === 'string') {
            this.calendar?.removeEventById(event.id);
            return true;
        }
        if (isJson(event)) {
            event = JSON.parse(event);
            this.calendar?.removeEventById(event.id);
            return true;
        }
        if (typeof event === 'string') {
            this.calendar?.removeEventById(event);
            return true;
        }
        return false;
    }

    /**
     * Retrieves an event object from the calendar by ID.
     * @event-calendar/core uses getEventById(id) — same method name as FullCalendar.
     */
    getEvent(event) {
        if (isJson(event)) {
            event = JSON.parse(event);
            return this.calendar?.getEventById(event.id);
        }
        if (typeof event === 'string') return this.calendar?.getEventById(event);
        return event;
    }

    /**
     * Updates a single property on a calendar event.
     * @event-calendar/core uses updateEvent({...event, [prop]: value})
     * instead of FullCalendar's event.setProp(prop, value).
     */
    setEventProperty(event, prop, value) {
        const eventInstance = this.getEvent(event);
        if (eventInstance) {
            this.calendar?.updateEvent({ ...eventInstance, [prop]: value });
            return true;
        }
        return false;
    }

    // -------------------------------------------------------------------------
    // Timezone Utilities
    // -------------------------------------------------------------------------

    /**
     * Converts a Date whose **local** fields represent a wall-clock time back
     * into the correct UTC instant for that moment in the given timezone.
     *
     * This is the inverse of toCalendarDate().
     *
     * When the calendar returns a Date from dateFromPoint() or an eventDrop
     * callback, its local fields equal the wall-clock time the user sees on
     * screen (because we passed "fake local" Dates in and the library echoes
     * them back the same way).  We must convert those local fields to a true
     * UTC instant before sending to the API.
     *
     * Example: user drops at 22:30 on Apr 6 (visible on screen, SGT)
     *   date.getHours() === 22, date.getDate() === 6
     *   → returns a Date whose getUTCHours() === 14 (22:30 SGT = 14:30 UTC)
     *
     * @param {Date}   date      The Date returned by dateFromPoint() or eventDrop.
     * @param {string} timezone  IANA timezone string, e.g. 'Asia/Singapore'.
     * @returns {Date}
     */
    _reinterpretDateInTimezone(date, timezone) {
        try {
            // Read the local fields — these hold the wall-clock time the user
            // sees on screen.
            const y = date.getFullYear();
            const mo = date.getMonth() + 1;
            const d = date.getDate();
            const h = date.getHours();
            const mi = date.getMinutes();
            const s = date.getSeconds();

            // Build a UTC probe at the same wall-clock instant and ask Intl
            // what offset the target timezone applies at that moment.
            const wallClock = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
            const probe = new Date(`${wallClock}Z`);
            const parts = new Intl.DateTimeFormat('en-US', {
                timeZone: timezone,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: false,
            }).formatToParts(probe);

            const get = (type) => parseInt(parts.find((p) => p.type === type)?.value ?? '0', 10);
            const tzHour = get('hour') % 24;
            const probeLocal = Date.UTC(get('year'), get('month') - 1, get('day'), tzHour, get('minute'), get('second'));
            const offsetMs = probe.getTime() - probeLocal;

            const wallMs = Date.UTC(y, mo - 1, d, h, mi, s);
            return new Date(wallMs + offsetMs);
        } catch {
            return date;
        }
    }
}
