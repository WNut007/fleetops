import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';
import PagedList from '../../../utils/paged-list';
import calculateMapDrawerDropdownPosition from '../../../utils/map-drawer-dropdown-position';

export default class MapDrawerPlaceListingComponent extends Component {
    @service placeActions;
    @service store;
    @service mapManager;
    @service hostRouter;
    @service intl;
    @service notifications;
    @tracked query = '';

    /** One server page at a time (QMS pager), searched on the server. */
    list = new PagedList((params) => this.store.query('place', { sort: '-created_at', ...params }), { onError: (error) => this.notifications.serverError(error) });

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
                label: this.intl.t('column.address'),
                valuePath: 'address',
                width: '200px',
                cellComponent: 'table/cell/anchor',
                onClick: this.view,
                showOnlineIndicator: true,
            },
            {
                label: this.intl.t('column.location'),
                valuePath: 'location',
                width: '80px',
                cellComponent: 'table/cell/point',
                onClick: this.locate,
            },
            {
                label: '',
                cellComponent: 'table/cell/dropdown',
                ddButtonText: false,
                ddButtonIcon: 'ellipsis-h',
                ddButtonIconPrefix: 'fas',
                ddMenuLabel: this.intl.t('common.resource-actions', { resource: this.intl.t('resource.place') }),
                cellClassNames: 'overflow-visible',
                wrapperClass: 'flex items-center justify-end mx-2',
                renderInPlace: false,
                calculatePosition: calculateMapDrawerDropdownPosition,
                width: '90px',
                actions: [
                    {
                        label: this.intl.t('common.view-resource', { resource: this.intl.t('resource.place') }),
                        fn: this.view,
                        permission: 'fleet-ops view place',
                    },
                    {
                        label: this.intl.t('common.edit-resource', { resource: this.intl.t('resource.place') }),
                        fn: this.edit,
                        permission: 'fleet-ops update place',
                    },
                    {
                        separator: true,
                    },
                    {
                        label: this.intl.t('place.actions.locate-place', { resource: this.intl.t('resource.place') }),
                        fn: this.locate,
                        permission: 'fleet-ops view place',
                    },
                    {
                        separator: true,
                    },
                    {
                        label: this.intl.t('common.delete-resource', { resource: this.intl.t('resource.place') }),
                        fn: this.placeActions.delete,
                        permission: 'fleet-ops delete place',
                    },
                ],
                sortable: false,
                filterable: false,
                resizable: false,
                searchable: false,
            },
        ];
    }

    @action view(place) {
        this.mapManager.focusResource(place, 16, {
            paddingBottomRight: [300, 200],
            moveend: () => {
                this.placeActions.panel.view(place);
            },
        });
    }

    @action edit(place) {
        this.mapManager.focusResource(place, 16, {
            paddingBottomRight: [300, 200],
            moveend: () => {
                this.placeActions.panel.edit(place);
            },
        });
    }

    @action locate(place) {
        this.mapManager.focusResource(place, 18, {
            paddingBottomRight: [300, 200],
        });
    }
}
