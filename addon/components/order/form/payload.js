import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action, get } from '@ember/object';
import { isArray } from '@ember/array';
import { UNITS, getMeta, quantityOf, lineWeightKg, totals, toNumber } from '../../../utils/item-grid';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** Rows shown before "ดูทั้งหมด (N)" (round 2 §C.15). */
export const VISIBLE_ROWS = 10;
/** Below this container width the rows go to two lines and the quick add wraps (§C.14). */
export const NARROW_WIDTH = 600;
export const TYPE_KEYS = [
    'entity',
    'parcel',
    'package',
    'product',
    'item',
    'sku',
    'document',
    'envelope',
    'box',
    'carton',
    'case',
    'bundle',
    'bag',
    'tote',
    'crate',
    'pallet',
    'container',
    'freight',
    'cargo',
    'equipment',
    'machinery',
    'asset',
    'return',
    'sample',
    'spare_part',
    'medical_supply',
    'food',
    'beverage',
    'retail_goods',
    'passenger',
];

const asArray = (list) => (list?.toArray ? list.toArray() : [...(list ?? [])]);

/**
 * Classic order form (side panel / quick form): the สินค้า section (round 2 §C, payload.png / payload_n.png).
 * A row list instead of item cards, a one-line quick add (name + qty + unit, Enter adds) and "เพิ่มแบบละเอียด" for
 * the full item modal. Quantity / unit / weight use the same storage as the order entry item grid
 * (utils/item-grid: entity.meta + the line weight in kg), so both forms read and write the same items.
 */
export default class OrderFormPayloadComponent extends Component {
    @service store;
    @service fetch;
    @service intl;
    @service entityActions;
    @service orderCreation;
    @service modalsManager;

    @tracked draftName = '';
    @tracked draftQuantity = '1';
    @tracked draftUnit = UNITS[0];
    @tracked showAll = false;
    @tracked narrow = false;

    units = UNITS;
    #observer = null;

    get entities() {
        const list = this.args.resource?.payload?.entities ?? [];
        // consume the array's tag, so adding / removing re-renders for any array kind (hasMany or A())
        get(list, '[]');
        return list;
    }

    get waypoints() {
        return this.args.resource?.payload?.waypoints ?? [];
    }

    get summary() {
        return totals(asArray(this.entities));
    }

    get hasEntities() {
        return this.entities.length > 0;
    }

    get rows() {
        const rows = asArray(this.entities).map((entity, index) => this.#row(entity, index));
        return this.showAll ? rows : rows.slice(0, VISIBLE_ROWS);
    }

    get hiddenCount() {
        return Math.max(0, this.entities.length - VISIBLE_ROWS);
    }

    get canAddQuick() {
        return Boolean(String(this.draftName ?? '').trim());
    }

    #row(entity, index) {
        const meta = getMeta(entity);
        const type = entity.type && TYPE_KEYS.includes(entity.type) ? this.intl.t(`order.payload-list.types.${entity.type}`) : entity.type;
        return {
            entity,
            index,
            name: entity.name || this.intl.t('order.payload-list.unnamed'),
            sub: [entity.sku ? this.intl.t('order.payload-list.sku', { sku: entity.sku }) : null, type].filter(Boolean).join(' · '),
            quantity: quantityOf(entity),
            unit: meta.unit ?? UNITS[0],
            weight: lineWeightKg(entity),
            stop: this.#stopFor(entity),
            photo: entity.photo_url && !String(entity.photo_url).includes('placeholder') ? entity.photo_url : null,
        };
    }

    /** The drop-off an item goes to: pin letter + name (same letters as the order entry grid). */
    #stopFor(entity) {
        const key = entity.destination_uuid ?? getMeta(entity).destination_key;
        if (!key) return null;
        const waypoints = asArray(this.waypoints);
        const dropoff = this.args.resource?.payload?.dropoff;
        const stops = waypoints.length ? waypoints.map((waypoint, index) => ({ place: waypoint.place ?? waypoint, index })) : dropoff ? [{ place: dropoff, index: 1 }] : [];
        const stop = stops.find(({ place, index }) => (place?.id ?? `stop-${index}`) === key);
        if (!stop) return null;
        return { pin: LETTERS[stop.index] ?? '?', label: stop.place?.name || stop.place?.address || stop.place?.street1 || '' };
    }

    /* ── container width (narrow = two-line rows) ─────────────────────── */

    @action observeWidth(element) {
        const measure = () => {
            // layout width (not the transformed box): the container decides, not the screen
            const narrow = element.clientWidth < NARROW_WIDTH;
            if (narrow !== this.narrow) this.narrow = narrow;
        };
        measure();
        if (typeof ResizeObserver === 'function') {
            this.#observer = new ResizeObserver(measure);
            this.#observer.observe(element);
        }
    }

    @action unobserveWidth() {
        this.#observer?.disconnect();
        this.#observer = null;
    }

    /* ── quick add ─────────────────────────────────────────────────────── */

    @action setDraftName(event) {
        this.draftName = event.target.value;
    }

    @action setDraftQuantity(event) {
        this.draftQuantity = event.target.value;
    }

    @action setDraftUnit(event) {
        this.draftUnit = event.target.value;
    }

    @action onQuickKeydown(event) {
        if (event.key === 'Enter' && !event.isComposing) {
            // Enter adds the item; it never submits the order form
            event.preventDefault();
            event.stopPropagation();
            this.addQuick();
        }
    }

    @action addQuick() {
        const name = String(this.draftName ?? '').trim();
        if (!name) return;
        const quantity = toNumber(this.draftQuantity);
        const meta = { quantity: quantity && quantity > 0 ? quantity : 1, unit: this.draftUnit || UNITS[0] };
        const entity = this.store.createRecord('entity', { type: 'entity', name, meta });
        this.entities.pushObject(entity);
        this.draftName = '';
        this.draftQuantity = '1';
        this.requestServiceQuoteRefresh('entity.added');
    }

    /* ── rows ──────────────────────────────────────────────────────────── */

    @action toggleShowAll() {
        this.showAll = !this.showAll;
    }

    @action duplicateEntity(entity) {
        const copy = this.store.createRecord('entity', {
            type: entity.type ?? 'entity',
            name: entity.name,
            sku: entity.sku,
            weight: entity.weight,
            weight_unit: entity.weight_unit,
            length: entity.length,
            width: entity.width,
            height: entity.height,
            dimensions_unit: entity.dimensions_unit,
            declared_value: entity.declared_value,
            price: entity.price,
            sale_price: entity.sale_price,
            currency: entity.currency,
            destination_uuid: entity.destination_uuid,
            meta: { ...getMeta(entity) },
        });
        const index = this.entities.indexOf(entity);
        if (typeof this.entities.insertAt === 'function') this.entities.insertAt(index + 1, copy);
        else this.entities.pushObject(copy);
        this.requestServiceQuoteRefresh('entity.added');
    }

    @action removeEntity(entity) {
        // a saved item is deleted on the server: ask first (shared confirm); a new one just leaves the list
        if (!entity.isNew) {
            return this.modalsManager.confirm({
                title: this.intl.t('order.payload-list.delete-title', { name: entity.name || this.intl.t('order.payload-list.unnamed') }),
                body: this.intl.t('order.payload-list.delete-body'),
                acceptButtonText: this.intl.t('order.payload-list.delete'),
                acceptButtonScheme: 'danger',
                acceptButtonIcon: 'trash',
                declineButtonText: this.intl.t('order.payload-list.keep'),
                confirm: () =>
                    entity.destroyRecord().then(() => {
                        this.entities.removeObject?.(entity);
                        this.requestServiceQuoteRefresh('entity.removed');
                    }),
            });
        }

        this.entities.removeObject(entity);
        if (typeof entity.unloadRecord === 'function') entity.unloadRecord();
        this.requestServiceQuoteRefresh('entity.removed');
    }

    @action editEntity(entity) {
        this.entityActions.modal.edit(entity, {
            confirm: (modal) => {
                modal.done();
                this.requestServiceQuoteRefresh('entity.edited');
            },
        });
    }

    /** "เพิ่มแบบละเอียด": a new item in the existing item modal (price, size, photo); added when saved there. */
    @action addDetailed() {
        const entity = this.store.createRecord('entity', { type: 'entity', meta: { quantity: 1, unit: UNITS[0] } });
        this.entityActions.modal.edit(entity, {
            confirm: (modal) => {
                modal.done();
                this.entities.pushObject(entity);
                this.requestServiceQuoteRefresh('entity.added');
            },
            decline: (modal) => {
                modal.done();
                if (entity.isNew && typeof entity.unloadRecord === 'function') entity.unloadRecord();
            },
        });
    }

    /* ── kept from the item cards (imported orders, registry extensions) ── */

    get entitiesByImportId() {
        const groups = [];

        this.waypoints.forEach((waypoint) => {
            const importId = waypoint.place._import_id ?? null;
            if (importId) {
                const entities = this.entities.filter((entity) => entity._import_id === importId);
                groups.pushObject({ importId, waypoint, entities });
            }
        });

        return groups;
    }

    @action setEntityDestionation(index, { target }) {
        const { value } = target;

        this.entities[index].destination_uuid = value;
        this.requestServiceQuoteRefresh('entity.destination.changed');
    }

    @action addFromCustomEntity(customEntity) {
        const entity = this.store.createRecord('entity', {
            ...customEntity,
            id: undefined,
        });

        this.entities.pushObject(entity);
        this.requestServiceQuoteRefresh('entity.added');
    }

    @action addEntities(entities = []) {
        if (isArray(entities)) {
            this.entities.pushObjects(entities);
            if (entities.length) {
                this.requestServiceQuoteRefresh('entity.batch_added');
            }
        }
    }

    @action addEntity(importId = null) {
        const entity = this.store.createRecord('entity', {
            _import_id: typeof importId === 'string' ? importId : null,
            type: 'entity',
        });

        this.entities.pushObject(entity);
        this.requestServiceQuoteRefresh('entity.added');
    }

    @action setEntityQuoteField(entity, field, value) {
        this.setEntityValue(entity, field, value);
        this.requestServiceQuoteRefresh(`entity.${field}.changed`);
    }

    @action setEntityCurrency(entity, value) {
        this.setEntityValue(entity, 'currency', value);
        this.requestServiceQuoteRefresh('entity.currency.changed');
    }

    @action setEntityDimensionsUnit(entity, value) {
        this.setEntityValue(entity, 'dimensions_unit', value);
        this.requestServiceQuoteRefresh('entity.dimensions_unit.changed');
    }

    @action setEntityWeightUnit(entity, value) {
        this.setEntityValue(entity, 'weight_unit', value);
        this.requestServiceQuoteRefresh('entity.weight_unit.changed');
    }

    setEntityValue(entity, field, value) {
        if (typeof entity?.set === 'function') {
            entity.set(field, value);
            return;
        }

        entity[field] = value;
    }

    requestServiceQuoteRefresh(reason) {
        this.orderCreation.requestServiceQuoteRefresh(reason, this.args.resource);
    }
}
