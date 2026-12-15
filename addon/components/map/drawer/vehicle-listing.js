import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import PagedList from '../../../utils/paged-list';
import calculateMapDrawerDropdownPosition from '../../../utils/map-drawer-dropdown-position';

export default class MapDrawerVehicleListingComponent extends Component {
    @service vehicleActions;
    @service store;
    @service mapManager;
    @service hostRouter;
    @service intl;
    @service notifications;
    @tracked query = '';

    /** One server page at a time (QMS pager), searched on the server. */
    list = new PagedList((params) => this.store.query('vehicle', { sort: '-created_at', ...params }), { onError: (error) => this.notifications.serverError(error) });

    constructor() {
        super(...arguments);
        this.list.load();
    }

    willDestroy() {
        super.willDestroy(...arguments);
        this.list.destroy();
    }

    @action search({ target: { value } }) {
        this.query = value;
        this.list.search(value);
    }

    /** columns */
    get columns() {
        return [
            {
                label: this.intl.t('column.vehicle'),
                valuePath: 'display_name',
                photoPath: 'photo_url',
                width: '100px',
                cellComponent: 'cell/vehicle-identity',
                onClick: this.view,
            },
            {
                label: this.intl.t('column.location'),
                valuePath: 'location',
                width: '80px',
                cellComponent: 'cell/live-point',
                onClick: this.locate,
            },
            {
                label: this.intl.t('common.status'),
                valuePath: 'status',
                cellComponent: 'table/cell/status',
                width: '60px',
            },
            {
                label: this.intl.t('column.last-seen'),
                valuePath: 'updated_at',
                cellComponent: 'cell/last-seen',
                width: '60px',
            },
            {
                label: '',
                cellComponent: 'table/cell/dropdown',
                ddButtonText: false,
                ddButtonIcon: 'ellipsis-h',
                ddButtonIconPrefix: 'fas',
                ddMenuLabel: this.intl.t('common.resource-actions', { resource: this.intl.t('resource.vehicle') }),
                cellClassNames: 'overflow-visible',
                wrapperClass: 'flex items-center justify-end mx-2',
                renderInPlace: false,
                calculatePosition: calculateMapDrawerDropdownPosition,
                width: '90px',
                actions: [
                    {
                        label: this.intl.t('common.view-resource', { resource: this.intl.t('resource.vehicle') }),
                        fn: this.view,
                        permission: 'fleet-ops view vehicle',
                    },
                    {
                        label: this.intl.t('common.edit-resource', { resource: this.intl.t('resource.vehicle') }),
                        fn: this.edit,
                        permission: 'fleet-ops update vehicle',
                    },
                    {
                        label: this.intl.t('vehicle.actions.locate-vehicle'),
                        fn: this.locate,
                        permission: 'fleet-ops view vehicle',
                    },
                    {
                        separator: true,
                    },
                    {
                        label: this.intl.t('common.delete-resource', { resource: this.intl.t('resource.vehicle') }),
                        fn: this.vehicleActions.delete,
                        permission: 'fleet-ops delete vehicle',
                    },
                ],
                sortable: false,
                filterable: false,
                resizable: false,
                searchable: false,
            },
        ];
    }

    @action view(vehicle) {
        this.mapManager.focusResource(vehicle, 16, {
            paddingBottomRight: [300, 200],
            moveend: () => {
                this.vehicleActions.panel.view(vehicle);
            },
        });
    }

    @action edit(vehicle) {
        this.mapManager.focusResource(vehicle, 16, {
            paddingBottomRight: [300, 200],
            moveend: () => {
                this.vehicleActions.panel.edit(vehicle);
            },
        });
    }

    @action locate(vehicle) {
        this.mapManager.focusResource(vehicle, 18, {
            paddingBottomRight: [300, 200],
        });
    }
}
