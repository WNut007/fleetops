import { tracked } from '@glimmer/tracking';
import { get } from '@ember/object';
import { isArray } from '@ember/array';

/** The values the server knows (InstallationJob / InstallationCrew); labels are installation.* translations. */
export const JOB_TYPES = ['install', 'remove', 'repair'];
export const CREW_ROLES = ['lead', 'technician', 'helper', 'driver'];
export const PHOTO_STAGES = ['before', 'during', 'after', 'problem'];

const listOf = (value) => (isArray(value) ? value : (value?.toArray?.() ?? []));

/** What the office enters for the installation at one stop, while the order is being created. */
export class StopInstallation {
    @tracked job_type = 'install';
    @tracked scheduled_at = null;
    @tracked contractor = null;
    @tracked crew = [];
    @tracked notes = '';
    /** items of the stop the office unticked: an item added later is installed unless it says otherwise */
    @tracked excluded = [];
}

/** Whether an order config has installation steps ("ส่ง + ติดตั้ง", or a config made from it). */
export function hasInstallationSteps(orderConfig) {
    const flow = orderConfig?.flow;
    return Object.values(flow && typeof flow === 'object' ? flow : {}).some((step) => step?.code === 'installing' || step?.require_crew === true);
}

/** The order's items that go to a stop: those sent there, and those not sent anywhere yet. */
export function itemsForStop(order, place, index) {
    const keys = [place?.id, `stop-${index}`].filter(Boolean);
    return listOf(order?.payload?.entities).filter((entity) => {
        const destination = entity.destination_uuid ?? entity.meta?.destination_key;
        return !destination || keys.includes(destination);
    });
}

/** `order.installations` as the API takes it: one entry per stop with the switch on. */
export function serializeInstallations(order) {
    const entities = listOf(order?.payload?.entities);
    const waypoints = listOf(order?.payload?.waypoints);
    const entry = (stop, installation, place, index) => ({
        stop,
        job_type: installation.job_type,
        scheduled_at: installation.scheduled_at ? new Date(installation.scheduled_at).toISOString() : null,
        contractor_vendor_uuid: installation.contractor?.id ?? null,
        notes: installation.notes || null,
        crew: installation.crew.map(({ name, role }) => ({ name, role })),
        items: itemsForStop(order, place, index)
            .filter((entity) => !installation.excluded.includes(entity))
            .map((entity) => ({ entity_index: entities.indexOf(entity), qty: Number(entity.meta?.quantity) || 1 })),
    });

    if (waypoints.length) {
        return waypoints
            .map((waypoint, index) => {
                const installation = get(waypoint, 'installation');
                return installation && waypoint.type !== 'pickup' ? entry(index, installation, waypoint.place, index) : null;
            })
            .filter(Boolean);
    }

    const installation = order ? get(order, 'dropoff_installation') : null;
    return installation ? [entry('dropoff', installation, order.payload?.dropoff, 1)] : [];
}
