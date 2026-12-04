import Component from '@glimmer/component';
import { inject as service } from '@ember/service';
import { tracked } from '@glimmer/tracking';
import { task } from 'ember-concurrency';
import { getFleetOpsOptionLabel } from '../../helpers/get-fleet-ops-option-label';
import formatTableDate from '@fleetbase/ember-ui/utils/format-table-date';
import resourceRelation from '../../utils/relation-value';

const warningSeverities = ['warning', 'error', 'critical', 'high'];

export default class DeviceDetailsComponent extends Component {
    @service store;
    @service intl;

    @tracked sensors = [];
    @tracked events = [];
    @tracked sensorTotal;
    @tracked eventTotal;

    constructor() {
        super(...arguments);
        this.loadOperationalSummary.perform();
    }

    get resource() {
        return this.args.resource;
    }

    get displayName() {
        return this.resource?.displayName ?? this.resource?.name ?? this.resource?.device_id ?? this.resource?.serial_number ?? this.resource?.public_id ?? this.intl.t('resource.device');
    }

    get providerDescriptor() {
        return this.resource?.telematic?.provider_descriptor;
    }

    get providerLabel() {
        return this.providerDescriptor?.label ?? this.resource?.telematic?.name ?? this.resource?.provider ?? this.resource?.telematic_name;
    }

    get providerIcon() {
        return this.providerDescriptor?.icon;
    }

    get connectionStatus() {
        return this.resource?.connection_status ?? (this.resource?.is_online ? 'online' : 'offline');
    }

    get connectionTone() {
        switch (this.connectionStatus) {
            case 'online':
                return 'online';
            case 'recently_offline':
                return 'warning';
            case 'never_connected':
            case 'long_offline':
                return 'danger';
            default:
                return 'offline';
        }
    }

    get connectionLabel() {
        if (!this.connectionStatus) return this.intl.t('fleetops-ui.js.components.device.details.unknown');
        const key = `trailer.connectivity.${this.connectionStatus}`;
        return this.intl.exists(key) ? this.intl.t(key) : this.connectionStatus.replaceAll('_', ' ');
    }

    get attachedVehicleName() {
        return this.resource?.attached_to_name ?? this.resource?.attachable?.displayName ?? this.resource?.attachable?.display_name ?? this.resource?.attachable?.name;
    }

    get attachmentLabel() {
        return this.attachedVehicleName ?? this.intl.t('fleetops-ui.js.components.device.details.unattached');
    }

    get attachmentTone() {
        return this.attachedVehicleName ? 'success' : 'warning';
    }

    get lastSeenLabel() {
        return this.resource?.last_online_at ?? this.resource?.lastOnlineAt;
    }

    get signalLabel() {
        return this.resource?.signal_strength ?? this.resource?.data?.signal_strength ?? this.resource?.meta?.signal_strength;
    }

    get firmwareLabel() {
        return this.resource?.firmware_version ?? this.resource?.data?.firmware_version ?? this.resource?.meta?.firmware_version;
    }

    get lastPositionLabel() {
        const position = this.resource?.last_position;

        if (!position) {
            return null;
        }

        if (typeof position === 'string') {
            return position;
        }

        const latitude = position.latitude ?? position.lat ?? position.coordinates?.[1];
        const longitude = position.longitude ?? position.lng ?? position.lon ?? position.coordinates?.[0];

        if (latitude && longitude) {
            return `${latitude}, ${longitude}`;
        }

        return null;
    }

    get warningEventsCount() {
        return this.events.filter((event) => warningSeverities.includes(String(event.severity ?? '').toLowerCase())).length;
    }

    get unprocessedEventsCount() {
        return this.events.filter((event) => !event.processed_at).length;
    }

    get activeSensorsCount() {
        return this.sensors.filter((sensor) => sensor.is_active || sensor.status === 'active' || sensor.status === 'online').length;
    }

    get reportingSensorsCount() {
        return this.sensors.filter((sensor) => sensor.last_value || sensor.last_reading_at).length;
    }

    /** Stat strip cells (part 9a.4): icon colour by meaning, no tinted tiles. */
    get metrics() {
        const review = this.warningEventsCount + this.unprocessedEventsCount;
        return [
            {
                key: 'connection',
                label: this.intl.t('fleetops-ui.js.components.device.details.connection'),
                value: this.connectionLabel,
                icon: this.connectionStatus === 'online' ? 'signal' : 'power-off',
                tone: this.connectionStatus === 'online' ? 'normal' : this.connectionStatus === 'never_connected' ? 'empty' : 'warning',
            },
            {
                key: 'sensors',
                label: this.intl.t('fleetops-ui.js.components.device.details.sensors'),
                value: this.sensorTotal ?? this.sensors.length,
                meta: this.intl.t('fleetops-ui.js.components.device.details.active-count', { count: this.activeSensorsCount }),
                icon: 'gauge-high',
                tone: (this.sensorTotal ?? this.sensors.length) ? 'normal' : 'empty',
            },
            {
                key: 'events',
                label: this.intl.t('fleetops-ui.js.components.device.details.events'),
                value: this.eventTotal ?? this.events.length,
                meta: this.intl.t('fleetops-ui.js.components.device.details.review-count', { count: review }),
                icon: 'bolt',
                tone: review ? 'warning' : 'normal',
            },
            {
                key: 'vehicle',
                label: this.intl.t('fleetops-ui.js.components.device.details.vehicle'),
                value: this.attachmentLabel,
                icon: this.attachedVehicleName ? 'truck' : 'link-slash',
                tone: this.attachedVehicleName ? 'normal' : 'warning',
            },
        ];
    }

    get locale() {
        return this.intl.primaryLocale;
    }

    get warranty() {
        return resourceRelation(this.resource, 'warranty') ?? null;
    }

    get snapshotFields() {
        const r = this.resource ?? {};
        return [
            { key: 'location', label: this.intl.t('fleetops-ui.components.device.details.location'), value: r.location ?? this.lastPositionLabel },
            { key: 'last-seen', label: this.intl.t('fleetops-ui.components.device.panel-header.last-seen-label'), value: formatTableDate(this.lastSeenLabel, this.locale) },
            { key: 'provider', label: this.intl.t('fleetops-ui.components.device.panel-header.provider-label'), value: this.providerLabel },
            { key: 'signal', label: this.intl.t('fleetops-ui.components.device.panel-header.signal-label'), value: this.signalLabel },
            { key: 'data-frequency', label: this.intl.t('device.fields.data-frequency'), value: r.data_frequency },
            { key: 'firmware', label: this.intl.t('fleetops-ui.components.device.details.firmware'), value: this.firmwareLabel },
            { key: 'installation-date', label: this.intl.t('device.fields.installation-date'), value: formatTableDate(r.installation_date, this.locale) },
            { key: 'last-maintenance-date', label: this.intl.t('device.fields.last-maintenance-date'), value: formatTableDate(r.last_maintenance_date, this.locale) },
        ];
    }

    get criticalFields() {
        const r = this.resource ?? {};
        return [
            { key: 'type', label: this.intl.t('device.fields.device-type'), value: getFleetOpsOptionLabel('deviceTypes', r.type, this.intl) ?? r.type },
            { key: 'model', label: this.intl.t('device.fields.device-model'), value: r.model },
            { key: 'manufacturer', label: this.intl.t('device.fields.manufacturer'), value: r.manufacturer },
            { key: 'serial', label: this.intl.t('device.fields.serial-number'), value: r.serial_number },
            { key: 'device-id', label: 'Device ID', value: r.device_id },
            { key: 'imei', label: 'IMEI', value: r.imei },
            { key: 'imsi', label: 'IMSI', value: r.imsi },
            { key: 'internal-id', label: this.intl.t('fleetops-ui.components.device.details.internal-id'), value: r.internal_id },
            { key: 'notes', label: this.intl.t('device.fields.notes'), value: r.notes },
        ];
    }

    @task *loadOperationalSummary() {
        if (!this.resource?.id) {
            return;
        }

        try {
            const [sensors, events] = yield Promise.all([
                this.store.query('sensor', { device_uuid: this.resource.id, limit: 10 }),
                this.store.query('device-event', { device_uuid: this.resource.id, limit: 10, sort: '-created_at' }),
            ]);

            this.sensors = Array.from(sensors ?? []);
            this.events = Array.from(events ?? []);
            this.sensorTotal = sensors?.meta?.total;
            this.eventTotal = events?.meta?.total;
        } catch {
            this.sensors = [];
            this.events = [];
        }
    }
}
