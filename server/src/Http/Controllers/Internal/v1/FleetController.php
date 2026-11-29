<?php

namespace Fleetbase\FleetOps\Http\Controllers\Internal\v1;

use Fleetbase\FleetOps\Exports\FleetExport;
use Fleetbase\FleetOps\Http\Controllers\FleetOpsController;
use Fleetbase\FleetOps\Http\Requests\Internal\FleetActionRequest;
use Fleetbase\FleetOps\Http\Resources\v1\Driver as DriverResource;
use Fleetbase\FleetOps\Imports\FleetImport;
use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\Fleet;
use Fleetbase\FleetOps\Models\FleetDriver;
use Fleetbase\FleetOps\Models\FleetVehicle;
use Fleetbase\FleetOps\Models\Vehicle;
use Fleetbase\FleetOps\Support\LiveCacheService;
use Fleetbase\FleetOps\Support\LiveOrderQuery;
use Fleetbase\Http\Requests\ExportRequest;
use Fleetbase\Http\Requests\ImportRequest;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use Maatwebsite\Excel\Facades\Excel;

class FleetController extends FleetOpsController
{
    /**
     * The resource to query.
     *
     * @var string
     */
    public $resource = 'fleet';

    /**
     * Most unfinished jobs sent per driver when a panel asks for drivers.jobs (newest first).
     */
    public const PANEL_JOBS_PER_DRIVER = 50;

    /**
     * Request attribute: the fleet list sends no driver job lists (driver_jobs=count).
     */
    public const DRIVER_JOBS_COUNT_ONLY = 'fleetops.driver_jobs_count_only';

    /**
     * Handle post save transactions.
     */
    public function afterSave(Request $request, Fleet $fleet)
    {
        $customFieldValues = $request->inputArray('fleet.custom_field_values');
        if ($customFieldValues) {
            $fleet->syncCustomFieldValues($customFieldValues);
        }
    }

    /**
     * Query callback when querying record.
     *
     * @param \Illuminate\Database\Query\Builder $query
     * @param Request                            $request
     */
    public static function onQueryRecord($query, $request): void
    {
        // Panels ask for drivers.jobs to show what each driver is busy with, but the relation
        // is every order a driver ever had, each serialized with its payload, config and
        // tracking (~16 KB): the fleet list took 4+ s with a handful of orders per driver and
        // grows without bound. Only unfinished jobs are used (Driver.activeJobs), at most
        // PANEL_JOBS_PER_DRIVER of the newest per driver so the response stays bounded however many
        // jobs are left open (failed orders, for one, are never closed). The panel renders them with
        // the live map's order card, so they are sent as the same compact Index\Order resource as
        // live/orders: the full resource added the order config, the whole payload and a QR code and
        // barcode image generated per job (~11 KB and most of the 13 s for 765 jobs).
        $with = array_map('strval', (array) $request->input('with', []));
        if (in_array('drivers.jobs', $with, true)) {
            $query->with(['drivers.jobs' => function ($jobs) {
                $jobs->whereNotIn('status', ['completed', 'canceled'])
                    ->with(LiveOrderQuery::listRelations())
                    ->orderByDesc('created_at')
                    ->orderByDesc('id')
                    ->limit(static::PANEL_JOBS_PER_DRIVER);
            }]);
            $request->attributes->set(DriverResource::COMPACT_JOBS, true);
        }

        // driver_jobs=count: the live map panel's driver rows show only how many unfinished jobs a
        // driver has (live/orders/counts) and load the list when a row is opened (live/orders?driver=),
        // so no job list is sent here at all; a driver's current job comes as a compact row.
        if ($request->input('driver_jobs') === 'count') {
            $request->attributes->set(static::DRIVER_JOBS_COUNT_ONLY, true);
            $request->attributes->set(DriverResource::COMPACT_JOBS, true);
            if (in_array('drivers.currentJob', $with, true)) {
                $query->with(['drivers.currentJob' => fn ($order) => $order->with(LiveOrderQuery::listRelations())]);
            }
        }

        // What each row reads (counts, driver users/vehicles), loaded once for the page instead of
        // once per fleet, for every fleet list: the fleets page itself does not ask for drivers.jobs
        $query->afterQuery(fn ($fleets) => static::preloadFleetListRows($fleets));

        if ($request->has('excludeDriverJobs')) {
            $excludeJobs = $request->inputArray('excludeDriverJobs');
            $query->with('drivers', function ($query) use ($excludeJobs) {
                $query->with('jobs', function ($query) use ($excludeJobs) {
                    if (is_array($excludeJobs)) {
                        $isUuids = collect($excludeJobs)->every(function ($id) {
                            return Str::isUuid($id);
                        });

                        if ($isUuids) {
                            $query->whereNotIn('uuid', $excludeJobs);
                        } else {
                            $query->whereNotIn('public_id', $excludeJobs);
                        }
                    }

                    $query->whereHas(
                        'payload',
                        function ($q) {
                            $q->where(
                                function ($q) {
                                    $q->whereHas('waypoints');
                                    $q->orWhereHas('pickup');
                                    $q->orWhereHas('dropoff');
                                }
                            );
                            $q->with(['entities', 'waypoints', 'dropoff', 'pickup', 'return']);
                        }
                    );
                    $query->whereHas('trackingNumber');
                    $query->whereHas('trackingStatuses');
                    $query->with(
                        [
                            'payload',
                            'trackingNumber',
                            'trackingStatuses',
                        ]
                    );
                });
            });
        }
    }

    /**
     * Bulk-load what the fleet list serializes for every fleet and driver: vehicle counts,
     * each driver's user, assigned vehicle and order count. Only relations the response reads
     * anyway are loaded, so its content does not change. fast-paginate also runs this on its
     * key-only inner query, where drivers are not loaded; that case is skipped.
     */
    protected static function preloadFleetListRows($fleets)
    {
        // fast-paginate also runs this callback on its key-only inner query: skip rows without columns
        if (!$fleets instanceof \Illuminate\Database\Eloquent\Collection || $fleets->isEmpty() || !array_key_exists('name', $fleets->first()->getAttributes())) {
            return $fleets;
        }

        $fleets->loadCount(['vehicles', 'vehicles as vehicles_online_count' => fn ($q) => $q->where('online', 1)]);

        // Driver counts for pages that do not load the drivers themselves (the fleets list sends
        // with[]=parentFleet,serviceArea,zone only: four count queries per fleet otherwise)
        if (!$fleets->first()->relationLoaded('drivers')) {
            $fleets->loadCount(['drivers', 'drivers as drivers_online_count' => fn ($q) => $q->where('online', 1)]);

            return $fleets;
        }

        $drivers = new \Illuminate\Database\Eloquent\Collection($fleets->flatMap(fn ($fleet) => $fleet->drivers->all())->all());
        if ($drivers->isEmpty()) {
            return $fleets;
        }

        $drivers->loadMissing('user');
        $drivers->loadCount('orders');

        // Only drivers with a vehicle: the avatar accessor loads it for exactly these, and the
        // driver's `vehicle` key appears only when the relation is loaded.
        $withVehicle = $drivers->filter(fn ($driver) => $driver->vehicle_uuid && !$driver->relationLoaded('vehicle'))->values();
        if ($withVehicle->isNotEmpty()) {
            $withVehicle->load('vehicle');
        }

        // The panel's compact job rows: what their cards read (counts, users, current orders,
        // transactions), once for all drivers' jobs instead of per job
        if ($drivers->first()->relationLoaded('jobs')) {
            OrderController::preloadIndexRows(new \Illuminate\Database\Eloquent\Collection($drivers->flatMap(fn ($driver) => $driver->jobs->all())->all()));
        }

        // The same for the drivers' current jobs when they are sent as compact rows (driver_jobs=count)
        if (request()->attributes->get(static::DRIVER_JOBS_COUNT_ONLY) && $drivers->first()->relationLoaded('currentJob')) {
            OrderController::preloadIndexRows(new \Illuminate\Database\Eloquent\Collection($drivers->map(fn ($driver) => $driver->currentJob)->filter()->values()->all()));
        }

        return $fleets;
    }

    /**
     * Export the fleets to excel or csv.
     *
     * @return \Illuminate\Http\Response
     */
    public static function export(ExportRequest $request)
    {
        $format       = $request->input('format', 'xlsx');
        $selections   = $request->inputArray('selections');
        $fileName     = trim(Str::slug('fleets-' . date('Y-m-d-H:i')) . '.' . $format);

        return static::downloadExport(new FleetExport($selections), $fileName);
    }

    /**
     * Removes a driver from a fleet.
     *
     * @param Request $request
     *
     * @return \Illuminate\Http\Response
     */
    public static function removeDriver(FleetActionRequest $request)
    {
        $fleet  = static::findFleetByUuid($request->input('fleet'));
        $driver = static::findDriverByUuid($request->input('driver'));

        // check if driver is already in this fleet
        $deleted = static::deleteFleetDriverAssignment($fleet->uuid, $driver->uuid);

        static::invalidateOperationsMonitor();

        return static::jsonResponse(static::removedAssignmentPayload($deleted));
    }

    /**
     * Adds a driver to a fleet.
     *
     * @param Request $request
     *
     * @return \Illuminate\Http\Response
     */
    public static function assignDriver(FleetActionRequest $request)
    {
        $fleet  = static::findFleetByUuid($request->input('fleet'));
        $driver = static::findDriverByUuid($request->input('driver'));
        $added  = false;

        // check if driver is already in this fleet
        $exists = static::fleetDriverAssignmentExists($fleet->uuid, $driver->uuid);

        if (!$exists) {
            $added = static::createFleetDriverAssignment($fleet->uuid, $driver->uuid);
        }

        static::invalidateOperationsMonitor();

        return static::jsonResponse(static::assignmentPayload($exists, $added));
    }

    /**
     * Removes a vehicle from a fleet.
     *
     * @param Request $request
     *
     * @return \Illuminate\Http\Response
     */
    public static function removeVehicle(FleetActionRequest $request)
    {
        $fleet   = static::findFleetByUuid($request->input('fleet'));
        $vehicle = static::findVehicleByUuid($request->input('vehicle'));

        // check if vehicle is already in this fleet
        $deleted = static::deleteFleetVehicleAssignment($fleet->uuid, $vehicle->uuid);

        static::invalidateOperationsMonitor();

        return static::jsonResponse(static::removedAssignmentPayload($deleted));
    }

    /**
     * Adds a vehicle to a fleet.
     *
     * @param Request $request
     *
     * @return \Illuminate\Http\Response
     */
    public static function assignVehicle(FleetActionRequest $request)
    {
        $fleet   = static::findFleetByUuid($request->input('fleet'));
        $vehicle = static::findVehicleByUuid($request->input('vehicle'));
        $added   = false;

        // check if vehicle is already in this fleet
        $exists = static::fleetVehicleAssignmentExists($fleet->uuid, $vehicle->uuid);

        if (!$exists) {
            $added = static::createFleetVehicleAssignment($fleet->uuid, $vehicle->uuid);
        }

        static::invalidateOperationsMonitor();

        return static::jsonResponse(static::assignmentPayload($exists, $added));
    }

    public function import(ImportRequest $request)
    {
        $disk           = $request->input('disk', config('filesystems.default'));
        $files          = $request->resolveFilesFromIds();
        $importedCount  = 0;

        foreach ($files as $file) {
            try {
                $import = $this->createImport();
                $this->importFile($import, $file->path, $disk);
                $importedCount += $import->imported;
            } catch (\Throwable $e) {
                return response()->error('Invalid file, unable to proccess.');
            }
        }

        return static::jsonResponse(static::importCompletedPayload($importedCount));
    }

    protected static function downloadExport(FleetExport $export, string $fileName)
    {
        return Excel::download($export, $fileName);
    }

    protected static function findFleetByUuid(string $uuid): ?Fleet
    {
        return Fleet::where('uuid', $uuid)->first();
    }

    protected static function findDriverByUuid(string $uuid): ?Driver
    {
        return Driver::where('uuid', $uuid)->first();
    }

    protected static function findVehicleByUuid(string $uuid): ?Vehicle
    {
        return Vehicle::where('uuid', $uuid)->first();
    }

    protected static function fleetDriverAssignmentExists(string $fleetUuid, string $driverUuid): bool
    {
        return FleetDriver::where([
            'fleet_uuid'  => $fleetUuid,
            'driver_uuid' => $driverUuid,
        ])->exists();
    }

    protected static function createFleetDriverAssignment(string $fleetUuid, string $driverUuid): FleetDriver
    {
        return FleetDriver::create([
            'fleet_uuid'  => $fleetUuid,
            'driver_uuid' => $driverUuid,
        ]);
    }

    protected static function deleteFleetDriverAssignment(string $fleetUuid, string $driverUuid): mixed
    {
        $deleted = FleetDriver::where([
            'fleet_uuid'  => $fleetUuid,
            'driver_uuid' => $driverUuid,
        ])->delete();

        // Deleted without model events; fleet_drivers rows carry no company
        if ($deleted) {
            FleetDriver::invalidateApiCacheManually();
        }

        return $deleted;
    }

    protected static function fleetVehicleAssignmentExists(string $fleetUuid, string $vehicleUuid): bool
    {
        return FleetVehicle::where([
            'fleet_uuid'   => $fleetUuid,
            'vehicle_uuid' => $vehicleUuid,
        ])->exists();
    }

    protected static function createFleetVehicleAssignment(string $fleetUuid, string $vehicleUuid): FleetVehicle
    {
        return FleetVehicle::create([
            'fleet_uuid'   => $fleetUuid,
            'vehicle_uuid' => $vehicleUuid,
        ]);
    }

    protected static function deleteFleetVehicleAssignment(string $fleetUuid, string $vehicleUuid): mixed
    {
        $deleted = FleetVehicle::where([
            'fleet_uuid'   => $fleetUuid,
            'vehicle_uuid' => $vehicleUuid,
        ])->delete();

        // Deleted without model events; fleet_vehicles rows carry no company
        if ($deleted) {
            FleetVehicle::invalidateApiCacheManually();
        }

        return $deleted;
    }

    protected static function invalidateOperationsMonitor(): void
    {
        LiveCacheService::invalidate('operations-monitor');
    }

    protected function createImport(): FleetImport
    {
        return new FleetImport();
    }

    protected function importFile(FleetImport $import, string $path, string $disk): void
    {
        Excel::import($import, $path, $disk);
    }

    protected static function jsonResponse(array $payload)
    {
        return response()->json($payload);
    }

    protected static function assignmentPayload(bool $exists, mixed $added): array
    {
        return [
            'status' => 'ok',
            'exists' => $exists,
            'added'  => (bool) $added,
        ];
    }

    protected static function removedAssignmentPayload(mixed $deleted): array
    {
        return [
            'status'  => 'ok',
            'deleted' => $deleted,
        ];
    }

    protected static function importCompletedPayload(int $importedCount): array
    {
        return ['status' => 'ok', 'message' => 'Import completed', 'imported' => $importedCount];
    }
}
