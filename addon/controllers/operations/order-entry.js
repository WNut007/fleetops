import Controller from '@ember/controller';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { isArray } from '@ember/array';
import { task } from 'ember-concurrency';
import { debug } from '@ember/debug';
import { ORDER_FORM_ROUTES } from '../../utils/order-form-switch';

/** The sections of the page, in order (docs/order-entry/cc-order-entry.md §1). "service" is optional. */
export const SECTIONS = ['customer', 'route', 'items', 'service'];

const idOf = (value) => value?.id ?? value?.uuid ?? (typeof value === 'string' ? value : null);
const listOf = (value) => (isArray(value) ? value : (value?.toArray?.() ?? []));

/**
 * What the user has entered, as a comparable string (the order type is left out: it may be preset). A page whose
 * fingerprint still equals the one taken when it opened closes without asking.
 */
export function entryFingerprint(order) {
    if (!order) return '';
    const payload = order.payload;
    return JSON.stringify([
        order.internal_id || null,
        order.scheduled_at ? String(order.scheduled_at) : null,
        idOf(order.customer),
        idOf(order.facilitator),
        idOf(order.driver_assigned),
        idOf(order.vehicle_assigned),
        order.notes || null,
        Boolean(order.adhoc),
        Boolean(order.dispatched),
        Boolean(order.pod_required),
        idOf(payload?.pickup) ?? payload?.pickup?.address ?? null,
        idOf(payload?.dropoff) ?? payload?.dropoff?.address ?? null,
        idOf(payload?.return) ?? null,
        listOf(payload?.waypoints).map((waypoint) => idOf(waypoint?.place ?? waypoint) ?? waypoint?.place?.address ?? waypoint?.address ?? '?'),
        listOf(payload?.entities).map((entity) => entity?.name ?? '?'),
    ]);
}

const toArray = (value) => (isArray(value) ? value : (value?.toArray?.() ?? []));
const present = (value) => value !== null && value !== undefined && value !== '';

/**
 * Single order page ("ฟอร์มเต็ม"): one full-width page with four sections (ลูกค้า / เส้นทาง / สินค้า / บริการและค่าใช้จ่าย),
 * a sticky section nav with completion ticks and a live summary, collapse-to-summary, maximise, and keyboard shortcuts
 * (Ctrl/⌘+Enter creates, Ctrl/⌘+S keeps the draft, Esc restores a maximised section).
 *
 * Orders are built and saved exactly like the old create panel (orderCreation.newOrder, orderValidation, custom fields,
 * order.save()), so an order made here is identical to one made there.
 */
export default class OperationsOrderEntryController extends Controller {
    @service intl;
    @service loader;
    @service universe;
    @service notifications;
    @service hostRouter;
    @service orderCreation;
    @service orderValidation;
    @service orderPresentation;
    @service events;
    @service customerOrderHistory;
    @service modalsManager;

    @tracked order;
    @tracked collapsed = {};
    @tracked maximised = null;
    @tracked activeSection = 'customer';
    @tracked draftKept = false;
    @tracked showMissing = false;
    /** §G: the in-page "ปิดหน้านี้?" confirm; pendingLeave = the transition (or null = go back) it holds */
    @tracked confirmingLeave = false;
    /** §I: the header is one sticky 56px row once the page has scrolled */
    @tracked condensed = false;
    head = null;
    focusedSection = null;
    scroller = null;
    spyFrame = null;
    pendingLeave = null;
    returnTo = null;
    allowLeave = false;
    openedFingerprint = '';

    setup() {
        // switched here from ฟอร์มด่วน: continue with that order (it counts as entered, so closing asks)
        const carried = this.orderCreation.takeCarried();
        if (carried) {
            this.order = carried;
            this.orderCreation.addContext('order', carried);
            this.draftKept = false;
            this.collapsed = {};
            this.maximised = null;
            this.showMissing = false;
        } else if (!this.order || !this.draftKept) {
            this.order = this.orderCreation.newOrder();
            this.collapsed = {};
            this.maximised = null;
            this.activeSection = 'customer';
            this.showMissing = false;
        } else {
            // a kept draft: the creation service must point at it again (validation and quotes read it there)
            this.orderCreation.addContext('order', this.order);
        }
        this.confirmingLeave = false;
        this.pendingLeave = null;
        this.allowLeave = false;
        this.openedFingerprint = carried ? entryFingerprint({ payload: {} }) : this.draftKept ? '' : entryFingerprint(this.order);
        this._keydown = (event) => this.onKeydown(event);
        document.addEventListener('keydown', this._keydown);
    }

    teardown() {
        document.removeEventListener('keydown', this._keydown);
        this.scroller?.removeEventListener('scroll', this.onPageScroll);
        window.removeEventListener('resize', this.onPageScroll);
        this.scroller = null;
        this.head = null;
        this.maximised = null;
        // history is re-read on the next visit (an order created now belongs in it)
        this.customerOrderHistory.reset();
        if (!this.draftKept) {
            this.order = null;
        }
    }

    get payload() {
        return this.order?.payload;
    }

    get waypoints() {
        return toArray(this.payload?.waypoints);
    }

    get entities() {
        return toArray(this.payload?.entities);
    }

    /** Stops in route order: pickup, waypoints, dropoff (or the waypoint list in multi-stop mode). */
    get stops() {
        if (this.waypoints.length) {
            return this.waypoints.map((waypoint) => waypoint?.place ?? waypoint);
        }
        return [this.payload?.pickup, this.payload?.dropoff].filter(Boolean);
    }

    /** An order type with its own presentation profile keeps the form that profile defines (one block). */
    get profile() {
        return this.order ? this.orderPresentation.profileFor(this.order) : null;
    }

    // ── completeness (same rules as orderValidation) ───────────────────────────────────────────────────────
    get missing() {
        const order = this.order;
        if (!order) return [];
        const missing = [];
        if (!present(order.order_config_uuid) || !present(order.type)) missing.push({ section: 'customer', label: this.intl.t('order-entry.missing.order-type') });
        if (this.waypoints.length < 2) {
            if (!present(this.payload?.pickup)) missing.push({ section: 'route', label: this.intl.t('order-entry.missing.pickup') });
            if (!present(this.payload?.dropoff)) missing.push({ section: 'route', label: this.intl.t('order-entry.missing.dropoff') });
        }
        return missing;
    }

    get canCreate() {
        return this.order ? this.orderValidation.validate(this.order) : false;
    }

    isComplete(key) {
        if (key === 'items') return this.entities.length > 0;
        if (key === 'service') return present(this.order?.notes) || present(this.order?.service_quote_uuid) || present(this.order?.meta?.service_quote);
        return !this.missing.some((item) => item.section === key);
    }

    get sections() {
        return SECTIONS.map((key, index) => ({
            key,
            number: index + 1,
            optional: key === 'service',
            complete: this.isComplete(key),
            collapsed: this.collapsed[key] === true,
            maximised: this.maximised === key,
            title: this.intl.t(`order-entry.sections.${key}.title`),
            navLabel: this.navLabel(key),
            tabName: this.intl.t(`order-entry.tabs.${key}`),
            tabCount: this.tabCount(key),
            hint: this.intl.t(`order-entry.sections.${key}.hint`),
            chips: this.chipsFor(key),
        }));
    }

    /** the count after a tab name ("2 จุด", "4 รายการ"); hidden first when the tabs do not fit */
    tabCount(key) {
        if (key === 'route') return this.intl.t('order-entry.summary.stops', { count: this.stops.length });
        if (key === 'items') return this.intl.t('order-entry.summary.items', { count: this.entities.length });
        return null;
    }

    navLabel(key) {
        if (key === 'route') return this.intl.t('order-entry.nav.route', { count: this.stops.length });
        if (key === 'items') return this.intl.t('order-entry.nav.items', { count: this.entities.length });
        return this.intl.t(`order-entry.nav.${key}`);
    }

    /** One-line summary chips of a collapsed section (neworder3.png). */
    chipsFor(key) {
        const order = this.order;
        if (!order) return [];
        const chips = [];
        if (key === 'customer') {
            if (order.customer?.name) chips.push({ icon: 'buildings', text: order.customer.name });
            if (order.order_config?.name) chips.push({ icon: 'path', text: order.order_config.name });
            if (order.internal_id) chips.push({ icon: 'hash', text: order.internal_id });
            if (order.facilitator?.name) chips.push({ icon: 'truck', text: order.facilitator.name });
        }
        if (key === 'route') {
            this.stops.forEach((place, index) => {
                const name = place?.name || place?.street1 || place?.address;
                if (name) chips.push({ icon: index === 0 ? 'map-pin' : 'arrow-right', text: `${String.fromCharCode(65 + index)} ${name}` });
            });
        }
        if (key === 'items' && this.entities.length) {
            chips.push({ icon: 'package', text: this.intl.t('order-entry.nav.items', { count: this.entities.length }) });
            if (this.totalWeight) chips.push({ icon: 'scales', text: this.totalWeightText });
        }
        if (key === 'service') {
            if (order.notes) chips.push({ icon: 'note', text: String(order.notes).slice(0, 40) });
        }
        return chips;
    }

    // ── live summary ──────────────────────────────────────────────────────────────────────────────────────
    get totalWeight() {
        return this.entities.reduce((sum, entity) => {
            const weight = Number(entity?.weight);
            if (!Number.isFinite(weight)) return sum;
            const unit = String(entity?.weight_unit ?? 'kg').toLowerCase();
            const kg = unit === 'g' ? weight / 1000 : unit === 'lb' || unit === 'lbs' ? weight * 0.4536 : unit === 't' ? weight * 1000 : weight;
            return sum + kg;
        }, 0);
    }

    get totalWeightText() {
        return this.intl.t('order-entry.summary.weight', { weight: Math.round(this.totalWeight).toLocaleString('th-TH') });
    }

    get summary() {
        const parts = [this.intl.t('order-entry.summary.stops', { count: this.stops.length }), this.intl.t('order-entry.summary.items', { count: this.entities.length })];
        parts.push(this.totalWeightText);
        return parts.join(' · ');
    }

    // ── sections: collapse / maximise / navigation ─────────────────────────────────────────────────────────
    @action toggleSection(key) {
        this.collapsed = { ...this.collapsed, [key]: !this.collapsed[key] };
    }

    @action expandSection(key) {
        this.collapsed = { ...this.collapsed, [key]: false };
    }

    @action collapseAll() {
        this.collapsed = Object.fromEntries(SECTIONS.map((key) => [key, true]));
    }

    @action expandAll() {
        this.collapsed = {};
    }

    @action jumpTo(key) {
        this.expandSection(key);
        this.activeSection = key;
        this.spyPausedUntil = Date.now() + 900; // the smooth scroll passes other sections: keep the clicked tab
        requestAnimationFrame(() => document.querySelector(`[data-order-entry-section="${key}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }

    // ── header: condense on scroll + scroll-spy (§I) ───────────────────────────────────────────────────────
    @action registerHead(element) {
        this.head = element;
        this.scroller?.removeEventListener('scroll', this.onPageScroll);
        this.scroller = element.closest('.oe-page');
        this.scroller?.addEventListener('scroll', this.onPageScroll, { passive: true });
        window.addEventListener('resize', this.onPageScroll);
        this.onPageScroll();
    }

    /** condense past 72px, expand again only near the top (no flicker while its height changes); the active tab =
        the last section whose top has passed the header */
    @action onPageScroll() {
        if (this.spyFrame) return;
        this.spyFrame = requestAnimationFrame(() => {
            this.spyFrame = null;
            const page = this.scroller;
            const head = this.head;
            if (!page || !head || !head.isConnected) return;
            const top = page.scrollTop;
            if (!this.condensed && top > 72) this.condensed = true;
            else if (this.condensed && top < 8) this.condensed = false;
            const headBottom = head.getBoundingClientRect().bottom;
            page.style.setProperty('--oe-head-bottom', `${Math.round(headBottom)}px`);
            const side = window.innerWidth < 1440 ? 24 : Math.max(40, (page.clientWidth - 1600) / 2);
            page.style.setProperty('--oe-side', `${Math.floor(side)}px`);
            if (Date.now() < (this.spyPausedUntil ?? 0)) return;
            let active = null;
            for (const section of page.querySelectorAll('[data-order-entry-section]')) {
                if (section.getBoundingClientRect().top <= headBottom + 24) active = section.dataset.orderEntrySection;
            }
            // at the very bottom the last section counts as in view
            if (page.scrollTop + page.clientHeight >= page.scrollHeight - 4) {
                const all = page.querySelectorAll('[data-order-entry-section]');
                active = all[all.length - 1]?.dataset.orderEntrySection ?? active;
            }
            active = active ?? SECTIONS[0];
            if (active !== this.activeSection) this.activeSection = active;
        });
    }

    @action toggleMaximise(key) {
        this.maximised = this.maximised === key ? null : key;
        if (this.maximised) this.expandSection(key);
    }

    /** Moving into another section collapses the one just left when it is complete (neworder3.png). */
    @action onSectionFocus(key) {
        // the section focus was in (scroll-spy moves activeSection on its own)
        const previous = this.focusedSection;
        this.focusedSection = key;
        this.activeSection = key;
        if (previous && previous !== key && this.isComplete(previous) && !this.maximised) {
            this.collapsed = { ...this.collapsed, [previous]: true };
        }
    }

    // ── keyboard ──────────────────────────────────────────────────────────────────────────────────────────
    /**
     * §G Esc, one layer at a time: an open list / menu / date picker closes itself (and stops the key); then a
     * maximised section; then the item grid's selection; then the page (confirm when something was entered).
     * Esc never submits. Bubble phase on document, so every layer above has had the key first.
     */
    onKeydown(event) {
        const mod = event.ctrlKey || event.metaKey;
        // a modal or dropdown on top handles its own keys
        const layerOpen = document.querySelector('.flb--modal.show, .ember-basic-dropdown-content, .ig-float, .air-datepicker.-active-');
        if (event.key === 'Escape') {
            if (event.defaultPrevented || event.isComposing || layerOpen) return;
            event.preventDefault();
            if (this.confirmingLeave) return; // the shared confirm handles its own Esc (= กรอกต่อ)
            if (this.maximised) {
                this.maximised = null;
                return;
            }
            const clearSelection = document.querySelector('[data-test-item-grid-bulk-clear]');
            if (clearSelection) return clearSelection.click();
            return this.cancel();
        }
        if (this.confirmingLeave) return;
        if (mod && event.key === 'Enter') {
            if (layerOpen) return;
            event.preventDefault();
            this.create.perform();
        } else if (mod && (event.key === 's' || event.key === 'S')) {
            event.preventDefault();
            this.keepDraft();
        }
    }

    // ── leaving (§G): ยกเลิก, Esc, browser back, any link away ─────────────────────────────────────────────
    get isDirty() {
        if (this.draftKept) return false;
        return entryFingerprint(this.order) !== this.openedFingerprint;
    }

    /** ยกเลิก / Esc on the page: leave at once when nothing was entered, otherwise ask */
    @action cancel() {
        if (this.isDirty) {
            this.pendingLeave = null;
            return this.askLeave();
        }
        this.leave();
    }

    /**
     * The shared confirm (M.65): "ปิดหน้านี้?" [บันทึกร่าง] [กรอกต่อ] [ทิ้ง]. กรอกต่อ is the safe button: it has the
     * focus, and Esc / X / backdrop mean กรอกต่อ. One dialog at a time.
     */
    askLeave() {
        if (this.confirmingLeave) return;
        this.confirmingLeave = true;
        this.modalsManager.confirm({
            title: this.intl.t('order-entry.leave.title'),
            body: this.intl.t('order-entry.leave.body'),
            acceptButtonText: this.intl.t('order-entry.leave.discard'),
            acceptButtonScheme: 'danger',
            acceptButtonIcon: 'trash',
            declineButtonText: this.intl.t('order-entry.leave.stay'),
            extraButtonText: this.intl.t('order-entry.keep-draft'),
            extraButtonIcon: 'floppy-disk',
            extra: () => this.leaveKeepingDraft(),
            confirm: () => {
                this.leaveDiscarding();
            },
            decline: () => this.stayOnPage(),
        });
    }

    /** the route's willTransition: hold a transition away from a page with unsaved input and ask first */
    guardTransition(transition) {
        if (this.allowLeave || !this.isDirty) return true;
        transition.abort();
        // browser back already changed the address bar: put this page's URL back while the confirm is open
        const url = this.hostRouter.currentURL;
        if (transition.intent?.url && url && typeof window !== 'undefined') {
            const root = String(this.hostRouter.rootURL ?? '/').replace(/\/$/, '');
            window.history.pushState(window.history.state, '', `${root}${url}`);
        }
        this.pendingLeave = transition;
        this.askLeave();
        return false;
    }

    @action stayOnPage() {
        this.confirmingLeave = false;
        this.pendingLeave = null;
    }

    @action leaveKeepingDraft() {
        this.keepDraft();
        this.leave();
    }

    @action leaveDiscarding() {
        this.draftKept = false;
        this.leave();
    }

    /** go where the user came from: the held transition, else the previous route, else the order list */
    leave() {
        const pending = this.pendingLeave;
        this.confirmingLeave = false;
        this.pendingLeave = null;
        this.allowLeave = true;
        if (pending) return pending.retry();
        const back = this.returnTo && this.returnTo !== 'console.fleet-ops.operations.order-entry' ? this.returnTo : 'console.fleet-ops.operations.orders.index';
        return this.hostRouter.transitionTo(back);
    }

    get allCollapsed() {
        return SECTIONS.every((key) => this.collapsed[key] === true);
    }

    @action goImport() {
        this.hostRouter.transitionTo('console.fleet-ops.operations.order-import');
    }

    /** ⋯ "สลับเป็นฟอร์มด่วน": the order goes along (round 2 J.44) */
    @action goClassic() {
        // a kept draft counts as entered too: it moves over instead of staying behind here
        if (this.isDirty || this.draftKept) this.orderCreation.carry(this.order);
        this.draftKept = false;
        this.allowLeave = true;
        this.hostRouter.transitionTo(ORDER_FORM_ROUTES.quick);
    }

    // ── actions ───────────────────────────────────────────────────────────────────────────────────────────
    @action keepDraft() {
        this.draftKept = true;
        this.notifications.success(this.intl.t('order-entry.draft-kept'));
    }

    @action discardDraft() {
        this.draftKept = false;
        this.order = this.orderCreation.newOrder();
        this.collapsed = {};
        this.showMissing = false;
    }

    @task *create() {
        const order = this.order;
        if (!order) return;
        if (this.orderValidation.validationFails(order)) {
            this.showMissing = true;
            const first = this.missing[0];
            if (first) this.jumpTo(first.section);
            return;
        }

        this.loader.showLoader('body', { loadingMessage: this.intl.t('common.creating-resource', { resource: this.intl.t('resource.order') }) + '...' });
        try {
            this.universe.trigger('fleet-ops.order.creating', order);
            if (order.cfManager) {
                const { created: customFieldValues } = yield order.cfManager.saveTo(order);
                order.custom_field_values.pushObjects(customFieldValues);
            }
            const createdOrder = yield order.save();
            this.events.trackResourceCreated(order);
            this.universe.trigger('fleet-ops.order.created', createdOrder);
            this.draftKept = false;
            this.allowLeave = true;
            yield this.hostRouter.transitionTo('console.fleet-ops.operations.orders.index.details', createdOrder);
            this.notifications.success(this.intl.t('common.resource-created-success-name', { resource: this.intl.t('resource.order'), resourceName: createdOrder.tracking }));
        } catch (err) {
            debug('Error creating order: ' + err.message);
            this.notifications.serverError(err);
        } finally {
            this.loader.removeLoader();
        }
    }
}
