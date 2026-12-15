import { localizeOptions } from './fleet-ops-options';
import { buildIdentityStub } from './identity-cell-resource';
import relationValue from './relation-value';

const connectionStatusOptions = [
    { label: 'Online', value: 'online' },
    { label: 'Recently Offline', value: 'recently_offline' },
    { label: 'Offline', value: 'offline' },
    { label: 'Long Offline', value: 'long_offline' },
    { label: 'Never Connected', value: 'never_connected' },
];

const attachmentStateOptions = [
    { label: 'Attached', value: 'attached' },
    { label: 'Unattached', value: 'unattached' },
];

export { connectionStatusOptions, attachmentStateOptions };

export default function buildDeviceTableColumns(controller, options = {}) {
    const { showProvider = true, showActions = true, deviceActionMode = 'route', showDeviceStatus = true } = options;
    const viewDevice =
        deviceActionMode === 'panel'
            ? (controller.deviceActions.panel?.view ?? controller.deviceActions.transition?.view)
            : (controller.deviceActions.transition?.view ?? controller.deviceActions.panel?.view);
    const editDevice =
        deviceActionMode === 'panel'
            ? (controller.deviceActions.panel?.edit ?? controller.deviceActions.transition?.edit)
            : (controller.deviceActions.transition?.edit ?? controller.deviceActions.panel?.edit);

    const columns = [
        {
            sticky: true,
            label: controller.intl.t('fleetops-ui.js.utils.device-table-columns.telematic-device'),
            valuePath: 'displayName',
            sortParam: 'name',
            cellComponent: 'cell/device-identity',
            action: viewDevice,
            permission: 'fleet-ops view device',
            resizable: true,
            sortable: true,
            filterable: true,
            filterParam: 'query',
            filterComponent: 'filter/string',
            showStatusDot: showDeviceStatus,
        },
        {
            label: controller.intl.t('fleetops-ui.js.utils.device-table-columns.connection'),
            valuePath: 'connection_status',
            cellComponent: 'cell/translated-value',
            translationPrefix: 'trailer.connectivity',
            badge: true,
            resizable: true,
            sortable: false,
            filterable: true,
            filterParam: 'connection_status',
            filterComponent: 'filter/multi-option',
            filterOptions: localizeOptions(controller.intl, 'local.utils.device-table-columns.connectionStatusOptions', connectionStatusOptions),
            filterOptionLabel: 'label',
            filterOptionValue: 'value',
        },
    ];
    const providerIdColumn = {
        label: controller.intl.t('fleetops-ui.js.utils.device-table-columns.provider-id-imei'),
        valuePath: 'device_id',
        resizable: true,
        sortable: true,
        filterable: true,
        filterParam: 'device_id',
        filterComponent: 'filter/string',
    };
    const vehicleColumn = {
        label: controller.intl?.t('device.attachment.asset') ?? 'Attached asset',
        valuePath: 'attached_to_name',
        cellComponent: 'cell/attachable-identity',
        permission: 'fleet-ops view vehicle',
        emptyText: '-',
        resourcePath: (device) => {
            const attachableType = `${device?.attachable_type ?? ''}`.toLowerCase();

            if (!device?.attachable_uuid || (attachableType && !attachableType.includes('vehicle') && !attachableType.includes('trailer'))) {
                return null;
            }

            return (
                relationValue(device, 'attachable') ??
                buildIdentityStub(device, {
                    type: attachableType.includes('trailer') ? 'trailer' : 'vehicle',
                    nameKey: 'attached_to_name',
                    load: () => controller.resolveAttachedVehicle?.(device),
                    extra: { plate_number: device.plate_number ?? device.call_sign ?? null },
                })
            );
        },
        resizable: true,
        sortable: false,
        filterable: true,
        filterParam: 'vehicle',
        filterComponent: 'filter/model',
        filterComponentPlaceholder: controller.intl.t('filter-placeholders.select-vehicle'),
        model: 'vehicle',
        modelNamePath: 'displayName',
    };

    if (showProvider) {
        columns.push({
            label: controller.intl.t('fleetops-ui.js.utils.device-table-columns.telematic-provider'),
            valuePath: 'telematic_name',
            cellComponent: 'cell/telematic-identity',
            resourcePath: (device) => relationValue(device, 'telematic') ?? buildIdentityStub(device, { type: 'telematic', load: () => device.get('telematic') }),
            action: controller.openTelematic,
            permission: 'fleet-ops view telematic',
            resizable: true,
            sortable: false,
            filterable: true,
            filterParam: 'telematic',
            filterComponent: 'filter/model',
            filterComponentPlaceholder: controller.intl.t('filter-placeholders.select-telematic'),
            model: 'telematic',
        });
        columns.push(vehicleColumn, providerIdColumn);
    } else {
        columns.push(providerIdColumn, vehicleColumn);
    }

    columns.push(
        {
            label: controller.intl.t('fleetops-ui.js.utils.device-table-columns.sensors'),
            valuePath: 'sensors_count',
            resizable: true,
            sortable: false,
            filterable: false,
        },
        {
            label: controller.intl.t('fleetops-ui.js.utils.device-table-columns.last-seen'),
            valuePath: 'lastOnlineAt',
            sortParam: 'last_online_at',
            resizable: true,
            sortable: true,
            filterable: true,
            filterParam: 'last_online_at',
            filterComponent: 'filter/date',
        },
        {
            label: controller.intl.t('fleetops-ui.js.utils.device-table-columns.provider'),
            valuePath: 'provider',
            hidden: true,
            resizable: true,
            sortable: true,
            filterable: true,
            filterParam: 'provider',
            filterComponent: 'filter/string',
        },
        {
            label: controller.intl.t('fleetops-ui.js.utils.device-table-columns.type'),
            valuePath: 'type',
            hidden: true,
            resizable: true,
            sortable: true,
            filterable: true,
            filterParam: 'type',
            filterComponent: 'filter/multi-option',
            filterOptions: controller.deviceTypeOptions,
            filterOptionLabel: 'label',
            filterOptionValue: 'value',
        },
        {
            label: controller.intl.t('fleetops-ui.js.utils.device-table-columns.serial-number'),
            valuePath: 'serial_number',
            hidden: true,
            resizable: true,
            sortable: true,
            filterable: true,
            filterParam: 'serial_number',
            filterComponent: 'filter/string',
        },
        {
            label: controller.intl.t('column.status'),
            valuePath: 'status',
            cellComponent: 'table/cell/status',
            hidden: true,
            resizable: true,
            sortable: true,
            filterable: true,
            filterParam: 'status',
            filterComponent: 'filter/multi-option',
            filterOptions: controller.deviceStatusOptions,
            filterOptionLabel: 'label',
            filterOptionValue: 'value',
        },
        {
            label: controller.intl.t('fleetops-ui.js.utils.device-table-columns.attachment'),
            valuePath: 'attachable_uuid',
            hidden: true,
            resizable: true,
            sortable: false,
            filterable: true,
            filterParam: 'attachment_state',
            filterComponent: 'filter/select',
            filterOptions: localizeOptions(controller.intl, 'local.utils.device-table-columns.attachmentStateOptions', attachmentStateOptions),
            filterOptionLabel: 'label',
            filterOptionValue: 'value',
        },
        {
            label: controller.intl.t('column.updated-at'),
            valuePath: 'updatedAt',
            sortParam: 'updated_at',
            resizable: true,
            sortable: true,
            hidden: true,
            filterable: true,
            filterComponent: 'filter/date',
        }
    );

    if (showActions) {
        columns.push({
            label: '',
            cellComponent: 'table/cell/dropdown',
            ddButtonText: false,
            ddButtonIcon: 'ellipsis-h',
            ddButtonIconPrefix: 'fas',
            ddMenuLabel: controller.intl.t('common.resource-actions', { resource: controller.intl.t('resource.device') }),
            cellClassNames: 'overflow-visible align-middle',
            wrapperClass: 'flex items-center justify-end mx-2',
            sticky: 'right',
            width: 60,
            actions: [
                {
                    label: controller.intl.t('common.view-resource', { resource: controller.intl.t('resource.device') }),
                    fn: viewDevice,
                    permission: 'fleet-ops view device',
                },
                {
                    label: controller.intl.t('common.edit-resource', { resource: controller.intl.t('resource.device') }),
                    fn: editDevice,
                    permission: 'fleet-ops update device',
                },
                {
                    label: controller.intl.t('device.attachment.attach-or-change'),
                    fn: controller.openAttachDeviceModal ?? controller.deviceActions.attachToVehicle,
                    permission: 'fleet-ops update device',
                },
                {
                    label: controller.intl.t('device.attachment.detach'),
                    fn: controller.deviceActions.detachFromVehicle,
                    permission: 'fleet-ops update device',
                    isVisible: controller.hasAttachedVehicle,
                },
                {
                    separator: true,
                    isVisible: controller.hasAttachedVehicle,
                },
                {
                    label: controller.intl.t('device.attachment.view-attached'),
                    fn: controller.viewAttachedVehicle,
                    permission: 'fleet-ops view vehicle',
                    isVisible: controller.hasAttachedVehicle,
                },
                {
                    label: controller.intl.t('device.attachment.locate-attached'),
                    fn: controller.locateAttachedVehicle,
                    permission: 'fleet-ops view vehicle',
                    isVisible: controller.hasAttachedVehicle,
                },
                ...(controller.openDeviceEvents
                    ? [
                          {
                              separator: true,
                          },
                          {
                              label: controller.intl.t('fleetops-ui.js.utils.device-table-columns.review-recent-events'),
                              fn: controller.openDeviceEvents,
                              permission: 'fleet-ops view device-event',
                          },
                      ]
                    : []),
            ],
            sortable: false,
            filterable: false,
            resizable: false,
            searchable: false,
        });
    }

    return columns;
}
