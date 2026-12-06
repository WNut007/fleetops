import Controller from '@ember/controller';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import { isArray } from '@ember/array';
import { task } from 'ember-concurrency';
import { debug } from '@ember/debug';

/** The sections of the page, in order (docs/order-entry/cc-order-entry.md §1). "service" is optional. */
export const SECTIONS = ['customer', 'route', 'items', 'service'];

const toArray = (value) => (isArray(value) ? value : (value?.toArray?.() ?? []));
const present = (value) => value !== null && value !== undefined && value !== '';

/**
 * Single order page ("ลองแบบใหม่"): one full-width page with four sections (ลูกค้า / เส้นทาง / สินค้า / บริการและค่าใช้จ่าย),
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

    @tracked order;
    @tracked collapsed = {};
    @tracked maximised = null;
    @tracked activeSection = 'customer';
    @tracked draftKept = false;
    @tracked showMissing = false;

    setup() {
        if (!this.order || !this.draftKept) {
            this.order = this.orderCreation.newOrder();
            this.collapsed = {};
            this.maximised = null;
            this.activeSection = 'customer';
            this.showMissing = false;
        } else {
            // a kept draft: the creation service must point at it again (validation and quotes read it there)
            this.orderCreation.addContext('order', this.order);
        }
        this._keydown = (event) => this.onKeydown(event);
        document.addEventListener('keydown', this._keydown);
    }

    teardown() {
        document.removeEventListener('keydown', this._keydown);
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
            hint: this.intl.t(`order-entry.sections.${key}.hint`),
            chips: this.chipsFor(key),
        }));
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
        if (this.totalWeight) parts.push(this.totalWeightText);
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
        requestAnimationFrame(() => document.querySelector(`[data-order-entry-section="${key}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    }

    @action toggleMaximise(key) {
        this.maximised = this.maximised === key ? null : key;
        if (this.maximised) this.expandSection(key);
    }

    /** Moving into another section collapses the one just left when it is complete (neworder3.png). */
    @action onSectionFocus(key) {
        const previous = this.activeSection;
        this.activeSection = key;
        if (previous && previous !== key && this.isComplete(previous) && !this.maximised) {
            this.collapsed = { ...this.collapsed, [previous]: true };
        }
    }

    // ── keyboard ──────────────────────────────────────────────────────────────────────────────────────────
    onKeydown(event) {
        const mod = event.ctrlKey || event.metaKey;
        // a modal or dropdown on top handles its own keys
        const layerOpen = document.querySelector('.flb--modal.show, .ember-basic-dropdown-content');
        if (mod && event.key === 'Enter') {
            if (layerOpen) return;
            event.preventDefault();
            this.create.perform();
        } else if (mod && (event.key === 's' || event.key === 'S')) {
            event.preventDefault();
            this.keepDraft();
        } else if (event.key === 'Escape' && this.maximised && !layerOpen) {
            event.preventDefault();
            this.maximised = null;
        }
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
