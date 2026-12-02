<?php

namespace Fleetbase\FleetOps\Support;

use Fleetbase\FleetOps\Http\Resources\v1\Index\Customer as CustomerIndexResource;
use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Tracking\TrackingOptions;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Relations\MorphTo;
use Illuminate\Support\Carbon;

class LiveOrderQuery
{
    public static array $baseExcludedStatuses   = ['canceled', 'completed', 'expired'];
    public static array $activeExcludedStatuses = ['created', 'completed', 'expired', 'order_canceled', 'canceled', 'pending'];

    /**
     * The live map order panel's filter pills: every unfinished order, orders with a driver, orders waiting for
     * one, and orders whose driver's location is older than the company's stale threshold (the rule of the
     * tracker's "stale GPS" warning: driver.updated_at older than stale_location_threshold_seconds).
     */
    public const FILTERS = ['all', 'assigned', 'unassigned', 'gps_stale'];

    public static function make(?string $companyUuid = null, array $options = []): Builder
    {
        $companyUuid       = $companyUuid ?: session('company');
        $exclude           = $options['exclude'] ?? [];
        $active            = $options['active'] ?? false;
        $unassigned        = $options['unassigned'] ?? false;
        $withRelations     = $options['with_relations'] ?? false;
        $applyPermissions  = $options['apply_permissions'] ?? true;

        // Route and tracking number checked on columns (see OrderListScope), not whereHas
        // subqueries per order that made the live counts grow with the order history
        $query = static::newOrderQuery($companyUuid)
            ->whereNotIn('status', static::$baseExcludedStatuses)
            ->whereNull('deleted_at');
        OrderListScope::routeAndTracking($query);

        if (!empty($exclude)) {
            $query->whereNotIn('public_id', $exclude);
        }

        if ($applyPermissions) {
            $query->applyDirectivesForPermissions('fleet-ops list order');
        }

        if ($active) {
            $query->whereHas('driverAssigned');
            $query->whereNotIn('status', static::$activeExcludedStatuses);
        }

        if ($unassigned) {
            $query->whereNull('driver_assigned_uuid');
        }

        // The order panel's search: tracking number, public or internal id, from the start (index-friendly prefix)
        $search = trim((string) ($options['search'] ?? ''));
        if ($search !== '') {
            $prefix = str_replace(['\\', '%', '_'], ['\\\\', '\%', '\_'], $search) . '%';
            $trackingTable = (new \Fleetbase\FleetOps\Models\TrackingNumber())->getTable();
            $query->where(function ($q) use ($prefix, $companyUuid, $trackingTable) {
                $q->where('public_id', 'like', $prefix)
                    ->orWhere('internal_id', 'like', $prefix)
                    // tracking numbers matched once on their index, not a correlated subquery per order
                    ->orWhereIn('tracking_number_uuid', fn ($tracking) => $tracking->select('uuid')->from($trackingTable)
                        ->where('company_uuid', $companyUuid)
                        ->where('tracking_number', 'like', $prefix));
            });
        }

        if (!empty($options['filter'])) {
            static::applyFilter($query, $options['filter'], $options['stale_before'] ?? null, $companyUuid);
        }

        // One driver's unfinished jobs (the live map panel's driver row, loaded when it is opened)
        if (!empty($options['driver'])) {
            $query->where('driver_assigned_uuid', $options['driver']);
        }

        if ($withRelations) {
            $query->with(static::listRelations());
        }

        return $query;
    }

    public static function applyFilter(Builder $query, string $filter, ?Carbon $staleBefore = null, ?string $companyUuid = null): Builder
    {
        switch ($filter) {
            case 'assigned':
                $query->whereHas('driverAssigned');
                break;
            case 'unassigned':
                $query->whereNull('driver_assigned_uuid');
                break;
            case 'gps_stale':
                $staleBefore = $staleBefore ?? static::staleBefore($companyUuid);
                $query->whereHas('driverAssigned', fn ($driver) => $driver->where('updated_at', '<', $staleBefore));
                break;
        }

        return $query;
    }

    /** Seconds after which a driver's location counts as stale (company tracking setting, default 300). */
    public static function staleAfterSeconds(?string $companyUuid = null): int
    {
        return max(1, (int) TrackingOptions::fromArray([], $companyUuid ?: session('company'))->staleLocationThresholdSeconds);
    }

    public static function staleBefore(?string $companyUuid = null): Carbon
    {
        return Carbon::now()->subSeconds(static::staleAfterSeconds($companyUuid));
    }

    /**
     * Every filter pill's count and the map badge's active count in ONE aggregate query over the same base
     * query as the lists (conditional sums; the driver is checked with an exists on its uuid per order).
     *
     * @return array{all:int, assigned:int, unassigned:int, gps_stale:int, active:int}
     */
    public static function filterCounts(?string $companyUuid = null, ?Carbon $staleBefore = null): array
    {
        $companyUuid = $companyUuid ?: session('company');
        $staleBefore = $staleBefore ?? static::staleBefore($companyUuid);
        $query       = static::make($companyUuid);
        $grammar     = $query->getQuery()->getGrammar();
        $orders      = $query->getModel()->getTable();
        $column      = fn (string $name) => $grammar->wrap($orders . '.' . $name);
        $driverRow   = 'select 1 from ' . $grammar->wrapTable((new Driver())->getTable()) . ' d where d.uuid = ' . $column('driver_assigned_uuid') . ' and d.deleted_at is null';
        $hasDriver   = 'exists (' . $driverRow . ')';
        $staleDriver = 'exists (' . $driverRow . ' and d.updated_at < ?)';
        $excluded    = implode(', ', array_fill(0, count(static::$activeExcludedStatuses), '?'));

        $row = $query->toBase()
            ->selectRaw('count(*) as all_count')
            ->selectRaw('coalesce(sum(case when ' . $hasDriver . ' then 1 else 0 end), 0) as assigned_count')
            ->selectRaw('coalesce(sum(case when ' . $column('driver_assigned_uuid') . ' is null then 1 else 0 end), 0) as unassigned_count')
            ->selectRaw('coalesce(sum(case when ' . $staleDriver . ' then 1 else 0 end), 0) as gps_stale_count', [$staleBefore])
            ->selectRaw('coalesce(sum(case when ' . $hasDriver . ' and ' . $column('status') . ' not in (' . $excluded . ') then 1 else 0 end), 0) as active_count', static::$activeExcludedStatuses)
            ->first();

        return [
            'all'        => (int) ($row->all_count ?? 0),
            'assigned'   => (int) ($row->assigned_count ?? 0),
            'unassigned' => (int) ($row->unassigned_count ?? 0),
            'gps_stale'  => (int) ($row->gps_stale_count ?? 0),
            'active'     => (int) ($row->active_count ?? 0),
        ];
    }

    /**
     * What an order card on the live map reads (Index\Order resource). The live order lists and the
     * fleet panel's driver jobs load the same set, so both render the same card.
     */
    public static function listRelations(): array
    {
        return [
            'payload.entities',
            'payload.dropoff',
            'payload.pickup',
            'payload.return',
            'payload.firstWaypointMarker.place',
            'payload.lastWaypointMarker.place',
            'trackingNumber',
            'trackingStatuses',
            'driverAssigned' => function ($query) {
                $query->without(['jobs', 'currentJob']);
            },
            'vehicleAssigned' => function ($query) {
                $query->without(['fleets', 'vendor']);
            },
            'customer' => static fn (MorphTo $relation) => CustomerIndexResource::withPhoto($relation),
            'facilitator',
        ];
    }

    protected static function newOrderQuery(string $companyUuid): Builder
    {
        return Order::where('company_uuid', $companyUuid);
    }
}
