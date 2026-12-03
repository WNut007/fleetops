<?php

namespace Fleetbase\FleetOps\Http\Controllers\Internal\v1;

use Fleetbase\FleetOps\Http\Filter\PlaceFilter;
use Fleetbase\FleetOps\Http\Resources\v1\Driver as DriverResource;
use Fleetbase\FleetOps\Http\Resources\v1\Index\Order as OrderIndexResource;
use Fleetbase\FleetOps\Http\Resources\v1\Index\Place as PlaceIndexResource;
use Fleetbase\FleetOps\Http\Resources\v1\Index\Vehicle as VehicleIndexResource;
use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\Fleet;
use Fleetbase\FleetOps\Models\FleetDriver;
use Fleetbase\FleetOps\Models\FleetVehicle;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Models\Place;
use Fleetbase\FleetOps\Models\Route;
use Fleetbase\FleetOps\Models\Vehicle;
use Fleetbase\FleetOps\Support\LiveCacheService;
use Fleetbase\FleetOps\Support\LiveOrderQuery;
use Fleetbase\FleetOps\Support\LiveSearch;
use Fleetbase\FleetOps\Support\Utils;
use Fleetbase\FleetOps\Traits\AuthorizesMethods;
use Fleetbase\Http\Controllers\Controller;
use Illuminate\Http\Request;

/**
 * Class LiveController.
 */
class LiveController extends Controller
{
    use AuthorizesMethods;

    public function __construct()
    {
        $this->authorizeMethods([
            'coordinates'           => 'list order',
            'routes'                => 'list order',
            'orders'                => 'list order',
            'orderCounts'           => 'list order',
            'drivers'               => 'list driver',
            'vehicles'              => 'list vehicle',
            'operationsMonitor'     => 'list order',
            'places'                => 'list place',
            'search'                => ['list order', 'list vehicle', 'list driver', 'list place'],
        ]);
    }

    /** Unfinished orders whose destinations live/coordinates returns, newest first. */
    protected const COORDINATES_LIMIT         = 100;
    protected const DEFAULT_VIEWPORT_LIMIT    = 500;
    protected const MAX_VIEWPORT_LIMIT        = 1000;
    protected const VIEWPORT_BOUNDS_PRECISION = 4;

    /** Paged live/orders (the order panel): default and largest page. */
    public const LIVE_ORDERS_PAGE_SIZE     = 30;
    public const LIVE_ORDERS_MAX_PAGE_SIZE = 100;

    /**
     * Get coordinates for active orders.
     *
     * @return \Illuminate\Http\JsonResponse
     */
    public function coordinates()
    {
        return LiveCacheService::remember('coordinates', [], function () {
            $coordinates = [];

            // Destinations of the newest unfinished orders. The console only uses this to pick a
            // starting map center (the first valid point), so it is capped: returning every
            // unfinished order (4,000+ on a busy account) cost ~1.5 s per request and a large
            // payload that the console also stores in its local cache.
            $orders = Order::where('company_uuid', session('company'))
                ->whereNotIn('status', ['canceled', 'completed'])
                ->with(['payload.dropoff', 'payload.pickup'])
                ->applyDirectivesForPermissions('fleet-ops list order')
                ->latest()
                ->orderByDesc('id')
                ->limit(static::COORDINATES_LIMIT)
                ->get();

            // Loop through each order to get its current destination location.
            // Filter out null and 0,0 fallback coordinates — these are returned
            // by getCurrentDestinationLocation() when an order has no dropoff or
            // waypoint set, and would cause the location service to resolve to
            // the ocean (0,0 = Gulf of Guinea).
            foreach ($orders as $order) {
                $location = $order->getCurrentDestinationLocation();
                if ($location && !($location->getLat() == 0 && $location->getLng() == 0)) {
                    $coordinates[] = $location;
                }
            }

            return response()->json($coordinates);
        });
    }

    /**
     * Get active routes for the current company.
     *
     * @return \Illuminate\Http\JsonResponse
     */
    public function routes()
    {
        return LiveCacheService::remember('routes', [], function () {
            // Fetch routes that are not canceled or completed and have an assigned driver
            $routes = Route::where('company_uuid', session('company'))
                ->whereHas(
                    'order',
                    function ($q) {
                        $q->whereNotIn('status', ['canceled', 'completed', 'expired']);
                        $q->whereNotNull('driver_assigned_uuid');
                        $q->whereNull('deleted_at');
                        $q->whereHas('trackingNumber');
                        $q->whereHas('trackingStatuses');
                        $q->whereHas('payload', function ($query) {
                            $query->where(
                                function ($q) {
                                    $q->whereHas('waypoints');
                                    $q->orWhereHas('pickup');
                                    $q->orWhereHas('dropoff');
                                }
                            );
                        });
                    }
                )
                ->with(['order.payload', 'order.trackingNumber', 'order.trackingStatuses', 'order.driverAssigned'])
                ->applyDirectivesForPermissions('fleet-ops list route')
                ->get();

            return response()->json($routes);
        });
    }

    /**
     * Get active orders with payload for the current company.
     *
     * @return \Illuminate\Http\Resources\Json\AnonymousResourceCollection
     */
    public function orders(Request $request)
    {
        $exclude     = $request->inputArray('exclude');
        $active      = $request->boolean('active');
        $unassigned  = $request->boolean('unassigned');
        $driver      = $this->resolveLiveDriverUuid($request->input('driver'));
        // The order panel's filter pill (LiveOrderQuery::FILTERS); unknown values list everything
        $filter      = in_array($request->input('filter'), LiveOrderQuery::FILTERS, true) ? $request->input('filter') : null;
        $search      = mb_substr(trim((string) $request->input('query', '')), 0, 64);

        // With `page` the list is paged: {orders, meta: {total, page, limit, last_page}}, the total
        // counted on the same query as the rows. Without it, the original response: up to 60 newest.
        $paged = $request->has('page');
        $page  = max(1, (int) $request->input('page', 1));
        $limit = $paged ? min(max((int) $request->input('limit', static::LIVE_ORDERS_PAGE_SIZE), 1), static::LIVE_ORDERS_MAX_PAGE_SIZE) : 60;

        // Cache key includes all parameters that affect the query
        $cacheParams = [
            'exclude'      => $exclude,
            'active'       => $active,
            'unassigned'   => $unassigned,
            'driver'       => $driver,
            'filter'       => $filter,
            'search'       => $search,
            'paged'        => $paged,
            'page'         => $page,
            'limit'        => $limit,
        ];

        return LiveCacheService::remember('orders', $cacheParams, function () use ($exclude, $active, $unassigned, $driver, $filter, $search, $paged, $page, $limit) {
            $staleAfter = $paged ? LiveOrderQuery::staleAfterSeconds(session('company')) : null;
            $query      = LiveOrderQuery::make(session('company'), [
                'exclude'        => $exclude,
                'active'         => $active,
                'unassigned'     => $unassigned,
                'driver'         => $driver,
                'filter'         => $filter,
                'search'         => $search,
                'stale_before'   => $staleAfter ? now()->subSeconds($staleAfter) : null,
                'with_relations' => true,
            ]);

            $total = $paged ? (clone $query)->count() : null;

            // Newest first; the id breaks ties so pages never overlap or skip rows
            $query->latest()->orderByDesc('id')->forPage($page, $limit);

            $orders = $query->get();

            // Counts, users, current orders and transactions the cards read, for all rows at once
            // (was ~8 queries per order: 524 queries for the 60 active orders)
            OrderController::preloadIndexRows($orders);

            if (!$paged) {
                return OrderIndexResource::collection($orders);
            }

            return response()->json([
                'orders' => OrderIndexResource::collection($orders),
                'meta'   => [
                    'total'     => $total,
                    'page'      => $page,
                    'limit'     => $limit,
                    'last_page' => max(1, (int) ceil($total / $limit)),
                    'filter'    => $filter ?? 'all',
                    // the cards flag "GPS not updated" with the same rule as the gps_stale filter
                    'stale_after_seconds' => $staleAfter,
                ],
            ]);
        });
    }

    /**
     * Totals for the live map's order panel and badge, from the same query as live/orders: active and
     * unassigned orders, and each driver's unfinished jobs (the panel's driver rows show the count and
     * load the list when opened).
     */
    public function orderCounts()
    {
        return LiveCacheService::remember('orders', ['counts' => true], function () {
            $company = session('company');

            $drivers = LiveOrderQuery::make($company)
                ->whereNotNull('driver_assigned_uuid')
                ->toBase()
                ->select('driver_assigned_uuid')
                ->selectRaw('count(*) as aggregate')
                ->groupBy('driver_assigned_uuid')
                ->pluck('aggregate', 'driver_assigned_uuid')
                ->map(fn ($count) => (int) $count);

            // the badge's active count and every filter pill's count: one aggregate query (was two counts)
            $counts = LiveOrderQuery::filterCounts($company);

            return response()->json([
                'active'     => $counts['active'],
                'unassigned' => $counts['unassigned'],
                'filters'    => [
                    'all'        => $counts['all'],
                    'assigned'   => $counts['assigned'],
                    'unassigned' => $counts['unassigned'],
                    'gps_stale'  => $counts['gps_stale'],
                ],
                'drivers'    => (object) $drivers->all(),
            ]);
        });
    }

    /**
     * A driver given by uuid or public id, as a uuid of this company. Null when none was given; a
     * driver that is not this company's gives a value that matches no order, so it lists nothing
     * rather than every order.
     */
    protected function resolveLiveDriverUuid($driver): ?string
    {
        if (empty($driver) || !is_string($driver)) {
            return null;
        }

        $uuid = Driver::where('company_uuid', session('company'))
            ->where(fn ($query) => $query->where('uuid', $driver)->orWhere('public_id', $driver))
            ->value('uuid');

        return $uuid ?? 'unknown-driver';
    }

    /**
     * Get drivers for the current company.
     *
     * @return \Illuminate\Http\JsonResponse
     */
    public function drivers(Request $request)
    {
        $bounds      = $this->normalizeLiveBounds($request);
        $limit       = $this->normalizeLiveLimit($request);
        // The map needs only the vehicle's identity, plate, status, position and devices (Index\DriverVehicle);
        // the console reloads the full driver / vehicle before a panel or form uses them.
        $request->attributes->set(DriverResource::COMPACT_VEHICLE, true);
        $cacheParams = ['bounds' => $bounds, 'limit' => $limit, 'shape' => 'compact-vehicle'];

        return LiveCacheService::remember('drivers', $cacheParams, function () use ($bounds, $limit) {
            // currentOrder is read by the driver resource for every row; loading it here avoids
            // one query per driver.
            $query = Driver::where(['company_uuid' => session('company')])
                ->with(['user', 'vehicle.devices', 'currentOrder'])
                ->withCount('orders')
                ->applyDirectivesForPermissions('fleet-ops list driver');

            $this->applyLiveLocationGuards($query);
            $this->applyLiveViewportBounds($query, $bounds);

            $query->orderByDesc('updated_at')->orderByDesc('id')->limit($limit);

            $drivers = $query->get();

            // The vehicle resource reads its driver's name: point it at the driver we already
            // have instead of one query per vehicle.
            foreach ($drivers as $driver) {
                if ($driver->relationLoaded('vehicle') && $driver->vehicle) {
                    $driver->vehicle->setRelation('driver', $driver);
                }
            }

            return DriverResource::collection($drivers);
        });
    }

    /**
     * Get vehicles for the current company.
     *
     * @return \Illuminate\Http\JsonResponse
     */
    public function vehicles(Request $request)
    {
        $bounds      = $this->normalizeLiveBounds($request);
        $limit       = $this->normalizeLiveLimit($request);
        $cacheParams = ['bounds' => $bounds, 'limit' => $limit];

        return LiveCacheService::remember('vehicles', $cacheParams, function () use ($bounds, $limit) {
            // Fetch vehicles that are online
            $query = Vehicle::where(['company_uuid' => session('company')])
                ->with(['devices', 'driver', 'currentTrailers'])
                ->applyDirectivesForPermissions('fleet-ops list vehicle');

            $this->applyLiveLocationGuards($query);
            $this->applyLiveViewportBounds($query, $bounds);

            $query->orderByDesc('updated_at')->orderByDesc('id')->limit($limit);

            $vehicles = $query->get();

            // Order counts and the active order for every vehicle in two queries, instead of
            // several per vehicle while the resource serializes (509 queries for 101 vehicles)
            VehicleIndexResource::preload($vehicles);

            return VehicleIndexResource::collection($vehicles);
        });
    }

    /**
     * Get the complete resource snapshot used by the operations sidebar monitor.
     *
     * @return array
     */
    public function operationsMonitor()
    {
        return LiveCacheService::remember('operations-monitor', [], function () {
            $drivers = Driver::where(['company_uuid' => session('company')])
                ->with(['user', 'vehicle'])
                ->applyDirectivesForPermissions('fleet-ops list driver')
                ->orderBy('id')
                ->get();

            // driver.user: vehicle rows show driver_name, read from the driver's user (one query per vehicle otherwise)
            $vehicles = Vehicle::where(['company_uuid' => session('company')])
                ->with(['driver.user'])
                ->applyDirectivesForPermissions('fleet-ops list vehicle')
                ->orderBy('id')
                ->get();

            $fleets = Fleet::where(['company_uuid' => session('company')])
                ->applyDirectivesForPermissions('fleet-ops list fleet')
                ->orderBy('name')
                ->orderBy('id')
                ->get();

            $driverIdsByUuid    = $drivers->pluck('uuid', 'uuid');
            $vehicleIdsByUuid   = $vehicles->pluck('uuid', 'uuid');
            $onlineDriverUuids  = $drivers->where('online', true)->pluck('uuid')->flip();
            $onlineVehicleUuids = $vehicles->where('online', true)->pluck('uuid')->flip();
            $fleetUuids         = $fleets->pluck('uuid');

            $driverMemberships = FleetDriver::whereIn('fleet_uuid', $fleetUuids)
                ->whereIn('driver_uuid', $driverIdsByUuid->keys())
                ->get()
                ->groupBy('fleet_uuid');

            $vehicleMemberships = FleetVehicle::whereIn('fleet_uuid', $fleetUuids)
                ->whereIn('vehicle_uuid', $vehicleIdsByUuid->keys())
                ->get()
                ->groupBy('fleet_uuid');

            $fleetNodes = $fleets->mapWithKeys(function (Fleet $fleet) use ($driverMemberships, $vehicleMemberships, $driverIdsByUuid, $vehicleIdsByUuid, $onlineDriverUuids, $onlineVehicleUuids) {
                $fleetDriverUuids  = $driverMemberships->get($fleet->uuid, collect())->pluck('driver_uuid')->unique()->values();
                $fleetVehicleUuids = $vehicleMemberships->get($fleet->uuid, collect())->pluck('vehicle_uuid')->unique()->values();
                $driverIds         = $fleetDriverUuids->map(fn ($uuid) => $driverIdsByUuid->get($uuid))->filter()->values();
                $vehicleIds        = $fleetVehicleUuids->map(fn ($uuid) => $vehicleIdsByUuid->get($uuid))->filter()->values();

                return [
                    $fleet->uuid => [
                        'id'                    => $fleet->uuid,
                        'uuid'                  => $fleet->uuid,
                        'public_id'             => $fleet->public_id,
                        'name'                  => $fleet->name,
                        'task'                  => $fleet->task,
                        'status'                => $fleet->status,
                        'slug'                  => $fleet->slug,
                        'parent_fleet_uuid'     => $fleet->parent_fleet_uuid,
                        'drivers_count'         => $driverIds->count(),
                        'drivers_online_count'  => $fleetDriverUuids->filter(fn ($uuid) => $onlineDriverUuids->has($uuid))->count(),
                        'vehicles_count'        => $vehicleIds->count(),
                        'vehicles_online_count' => $fleetVehicleUuids->filter(fn ($uuid) => $onlineVehicleUuids->has($uuid))->count(),
                        'driver_ids'            => $driverIds->all(),
                        'vehicle_ids'           => $vehicleIds->all(),
                        'subfleets'             => [],
                        'updated_at'            => $fleet->updated_at,
                        'created_at'            => $fleet->created_at,
                    ],
                ];
            });

            return [
                'drivers'  => $drivers->map(fn (Driver $driver) => $this->serializeMonitorDriver($driver))->values()->all(),
                'vehicles' => $vehicles->map(fn (Vehicle $vehicle) => $this->serializeMonitorVehicle($vehicle))->values()->all(),
                'fleets'   => $this->buildOperationsMonitorFleetTree($fleetNodes),
                'meta'     => [
                    'generated_at'   => now()->toISOString(),
                    'ttl'            => LiveCacheService::DEFAULT_TTL,
                    'drivers_count'  => $drivers->count(),
                    'vehicles_count' => $vehicles->count(),
                    'fleets_count'   => $fleets->count(),
                ],
            ];
        });
    }

    protected function serializeMonitorDriver(Driver $driver): array
    {
        return [
            'id'                    => $driver->uuid,
            'uuid'                  => $driver->uuid,
            'public_id'             => $driver->public_id,
            'company_uuid'          => $driver->company_uuid,
            'user_uuid'             => $driver->user_uuid,
            'vehicle_uuid'          => $driver->vehicle_uuid,
            'vendor_uuid'           => $driver->vendor_uuid,
            'current_job_uuid'      => $driver->current_job_uuid,
            'name'                  => $driver->name,
            'email'                 => $driver->email,
            'phone'                 => $driver->phone,
            'photo_url'             => $driver->photo_url,
            'avatar_url'            => $driver->photo_url,
            'vehicle_name'          => $driver->vehicle_name,
            'status'                => $driver->status,
            'location'              => Utils::castPoint($driver->location),
            'heading'               => (int) data_get($driver, 'heading', 0),
            'altitude'              => (int) data_get($driver, 'altitude', 0),
            'speed'                 => (int) data_get($driver, 'speed', 0),
            'online'                => (bool) data_get($driver, 'online', false),
            'assigned_orders_count' => null,
            'meta'                  => [
                '_index_resource' => true,
            ],
            'updated_at'            => $driver->updated_at,
            'created_at'            => $driver->created_at,
        ];
    }

    protected function serializeMonitorVehicle(Vehicle $vehicle): array
    {
        return [
            'id'                    => $vehicle->uuid,
            'uuid'                  => $vehicle->uuid,
            'public_id'             => $vehicle->public_id,
            'company_uuid'          => $vehicle->company_uuid,
            'vendor_uuid'           => $vehicle->vendor_uuid,
            'photo_uuid'            => $vehicle->photo_uuid,
            'internal_id'           => $vehicle->internal_id,
            'name'                  => $vehicle->name,
            'display_name'          => $vehicle->display_name,
            'driver_name'           => $vehicle->driver_name,
            'plate_number'          => $vehicle->plate_number,
            'serial_number'         => $vehicle->serial_number,
            'fuel_card_number'      => $vehicle->fuel_card_number,
            'vin'                   => $vehicle->vin,
            'make'                  => $vehicle->make,
            'model'                 => $vehicle->model,
            'year'                  => $vehicle->year,
            'photo_url'             => $vehicle->photo_url,
            'avatar_url'            => $vehicle->avatar_url,
            'status'                => $vehicle->status,
            'location'              => Utils::castPoint($vehicle->location),
            'heading'               => (int) data_get($vehicle, 'heading', 0),
            'altitude'              => (int) data_get($vehicle, 'altitude', 0),
            'speed'                 => (int) data_get($vehicle, 'speed', 0),
            'online'                => (bool) data_get($vehicle, 'online', false),
            'assigned_orders_count' => null,
            'meta'                  => [
                '_index_resource' => true,
            ],
            'updated_at'            => $vehicle->updated_at,
            'created_at'            => $vehicle->created_at,
        ];
    }

    protected function buildOperationsMonitorFleetTree($fleetNodes): array
    {
        $nodes = $fleetNodes->map(fn ($node) => $node)->all();

        foreach ($nodes as $uuid => $node) {
            $parentUuid = data_get($node, 'parent_fleet_uuid');

            if ($parentUuid && isset($nodes[$parentUuid])) {
                $nodes[$parentUuid]['subfleets'][] = &$nodes[$uuid];
            }
        }

        return collect($nodes)
            ->filter(fn ($node) => empty(data_get($node, 'parent_fleet_uuid')) || !isset($nodes[data_get($node, 'parent_fleet_uuid')]))
            ->values()
            ->all();
    }

    /**
     * The live map search box: vehicles, drivers, orders and places matching `query` (at least 2 characters), at
     * most `limit` (default 5, max 10) per group, company- and permission-scoped (Support\LiveSearch).
     *
     * @return \Illuminate\Http\JsonResponse
     */
    public function search(Request $request)
    {
        $limit = (int) $request->input('limit', LiveSearch::DEFAULT_LIMIT);

        return response()->json(LiveSearch::run((string) session('company'), (string) $request->input('query', ''), $limit ?: LiveSearch::DEFAULT_LIMIT));
    }

    /**
     * Get places based on filters for the current company.
     *
     * @return \Illuminate\Http\JsonResponse
     */
    public function places(Request $request)
    {
        $bounds = $this->normalizeLiveBounds($request);
        $limit  = $this->normalizeLiveLimit($request);

        // Cache key includes filter parameters
        $cacheParams = array_merge($request->only(['query', 'type', 'country']), [
            'bounds' => $bounds,
            'limit'  => $limit,
        ]);

        return LiveCacheService::remember('places', $cacheParams, function () use ($request, $bounds, $limit) {
            // Query places based on filters
            $query = Place::where(['company_uuid' => session('company')])
                ->filter(new PlaceFilter($request))
                ->applyDirectivesForPermissions('fleet-ops list place');

            $this->applyLiveLocationGuards($query);
            $this->applyLiveViewportBounds($query, $bounds);

            $query->orderByDesc('updated_at')->orderByDesc('id')->limit($limit);

            $places = $query->get();

            return PlaceIndexResource::collection($places);
        });
    }

    protected function normalizeLiveBounds(Request $request): ?array
    {
        $bounds = $request->input('bounds');

        if (!is_array($bounds) || count($bounds) !== 4) {
            return null;
        }

        $bounds = array_values($bounds);

        if (array_filter($bounds, fn ($value) => !is_numeric($value))) {
            return null;
        }

        [$south, $west, $north, $east] = array_map('floatval', $bounds);

        if ($south < -90 || $south > 90 || $north < -90 || $north > 90) {
            return null;
        }

        if ($west < -180 || $west > 180 || $east < -180 || $east > 180) {
            return null;
        }

        if ($south > $north || $west > $east) {
            return null;
        }

        return array_map(
            fn ($value) => round($value, static::VIEWPORT_BOUNDS_PRECISION),
            [$south, $west, $north, $east]
        );
    }

    protected function normalizeLiveLimit(Request $request): int
    {
        $limit = (int) $request->input('limit', static::DEFAULT_VIEWPORT_LIMIT);

        if ($limit < 1) {
            return static::DEFAULT_VIEWPORT_LIMIT;
        }

        return min($limit, static::MAX_VIEWPORT_LIMIT);
    }

    protected function applyLiveLocationGuards($query): void
    {
        $query->whereNotNull('location')
            ->whereRaw('
                ST_Y(location) BETWEEN -90 AND 90
                AND ST_X(location) BETWEEN -180 AND 180
                AND NOT (ST_X(location) = 0 AND ST_Y(location) = 0)
            ');
    }

    protected function applyLiveViewportBounds($query, ?array $bounds): void
    {
        if (!$bounds) {
            return;
        }

        [$south, $west, $north, $east] = $bounds;

        $query->whereRaw(
            'ST_Y(location) BETWEEN ? AND ? AND ST_X(location) BETWEEN ? AND ?',
            [$south, $north, $west, $east]
        );
    }
}
