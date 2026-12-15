import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import relationValue from '../../../utils/relation-value';
import { isArray } from '@ember/array';
import { startOfWeek, endOfWeek, format } from 'date-fns';
import PagedList from '../../../utils/paged-list';
import calculateMapDrawerDropdownPosition from '../../../utils/map-drawer-dropdown-position';

export default class MapDrawerDeviceEventListingComponent extends Component {
    @service store;
    @service hostRouter;
    @service notifications;
    @service deviceEventActions;
    @service deviceActions;
    @service intl;

    @tracked telematic = null;
    @tracked device = null;
    @tracked dateFilter = [format(startOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd'), format(endOfWeek(new Date(), { weekStartsOn: 1 }), 'yyyy-MM-dd')];

    /** One server page at a time (QMS pager), filtered on the server. */
    list = new PagedList((params) => this.store.query('device-event', { ...this.filters, ...params }), { onError: (error) => this.notifications.serverError(error) });

    get columns() {
        return [
            {
                label: this.intl.t('fleetops-ui.js.components.map.drawer.device-event-listing.event'),
                valuePath: 'event_type',
                cellComponent: 'table/cell/anchor',
                cellClassNames: 'uppercase',
                action: this.deviceEventActions.panel.view,
                permission: 'fleet-ops view device-event',
                resizable: true,
                sortable: true,
                filterable: true,
                filterParam: 'name',
                filterComponent: 'filter/string',
            },
            {
                label: this.intl.t('fleetops-ui.js.components.map.drawer.device-event-listing.device'),
                valuePath: 'device.displayName',
                cellComponent: 'cell/device-identity',
                resourcePath: (event) => relationValue(event, 'device'),
                action: this.deviceActions.panel.view,
                permission: 'fleet-ops view device',
                resizable: true,
                sortable: true,
                filterable: true,
                filterComponent: 'filter/model',
                filterComponentPlaceholder: this.intl.t('filter-placeholders.select-device'),
                filterParam: 'device',
                model: 'device',
            },
            {
                label: this.intl.t('fleetops-ui.js.components.map.drawer.device-event-listing.provider'),
                valuePath: 'provider',
                resizable: true,
                sortable: true,
                filterable: true,
                filterParam: 'provider',
                filterComponent: 'filter/string',
            },
            {
                label: this.intl.t('fleetops-ui.js.components.map.drawer.device-event-listing.severity'),
                valuePath: 'severity',
                resizable: true,
                sortable: true,
                filterable: true,
                filterParam: 'severity',
                filterComponent: 'filter/string',
            },
            {
                label: this.intl.t('fleetops-ui.js.components.map.drawer.device-event-listing.ident'),
                valuePath: 'ident',
                hidden: true,
                resizable: true,
                sortable: true,
            },
            {
                label: this.intl.t('fleetops-ui.js.components.map.drawer.device-event-listing.protocol'),
                valuePath: 'protocol',
                hidden: true,
                resizable: true,
                sortable: true,
            },
            {
                label: this.intl.t('fleetops-ui.js.components.map.drawer.device-event-listing.state'),
                valuePath: 'state',
                hidden: true,
                resizable: true,
                sortable: true,
            },
            {
                label: this.intl.t('fleetops-ui.js.components.map.drawer.device-event-listing.code'),
                valuePath: 'code',
                resizable: true,
                sortable: true,
                filterable: true,
                filterParam: 'code',
                filterComponent: 'filter/string',
            },
            {
                label: this.intl.t('column.created-at'),
                valuePath: 'createdAt',
                sortParam: 'created_at',
                width: '10%',
                resizable: true,
                sortable: true,
                filterable: true,
                filterComponent: 'filter/date',
            },
            {
                label: '',
                cellComponent: 'table/cell/dropdown',
                ddButtonText: false,
                ddButtonIcon: 'ellipsis-h',
                ddButtonIconPrefix: 'fas',
                ddMenuLabel: this.intl.t('common.resource-actions', { resource: this.intl.t('resource.device-event') }),
                cellClassNames: 'overflow-visible',
                wrapperClass: 'flex items-center justify-end mx-2',
                renderInPlace: false,
                calculatePosition: calculateMapDrawerDropdownPosition,
                width: '10%',
                actions: [
                    {
                        label: this.intl.t('common.view-resource', { resource: this.intl.t('resource.device-event') }),
                        fn: this.deviceEventActions.panel.view,
                        permission: 'fleet-ops view device-event',
                    },
                ],
                sortable: false,
                filterable: false,
                resizable: false,
                searchable: false,
            },
        ];
    }

    constructor() {
        super(...arguments);
        this.list.load(1);
    }

    @action onDeviceSelected(device) {
        this.device = device;
        this.list.load(1);
    }

    @action onTelematicSelected(telematic) {
        this.telematic = telematic;
        this.list.load(1);
    }

    @action onDateRangeChanged({ formattedDate }) {
        if (isArray(formattedDate) && formattedDate.length === 2) {
            this.dateFilter = formattedDate;
            this.list.load(1);
        }
    }

    willDestroy() {
        super.willDestroy(...arguments);
        this.list.destroy();
    }

    get filters() {
        const filters = { sort: 'created_at' };

        if (this.telematic) {
            filters.telematic = this.telematic.id;
        }

        if (this.device) {
            filters.device = this.device.id;
        }

        if (isArray(this.dateFilter) && this.dateFilter.length === 2) {
            filters.created_at = this.dateFilter.join(',');
        }

        return filters;
    }
}
