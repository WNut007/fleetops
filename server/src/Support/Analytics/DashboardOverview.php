<?php

namespace Fleetbase\FleetOps\Support\Analytics;

use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

/**
 * Everything the overview dashboard (phase 3, part 3) shows, in one payload, so the eight
 * widgets on the page share a single request. Real data only: a figure that needs data the
 * system does not record yet (promised delivery time, delay risk, lanes at risk) is returned
 * as null and the widget shows its empty state. Exceptions come from the Issues module.
 *
 * The range is a closed set of local calendar days in the company's timezone; the comparison
 * period is the same number of days immediately before it.
 */
class DashboardOverview extends AbstractAnalytics
{
    /** Order statuses per pipeline step; anything else in progress counts as "in transit". */
    public const PIPELINE = [
        'dispatched' => ['dispatched'],
        'started'    => ['started'],
        'in_transit' => ['enroute'],
        'completed'  => ['completed'],
    ];

    /** Statuses that are not on the road: never counted as "in transit" by the fallback. */
    public const NOT_IN_TRANSIT = ['created', 'pending', 'canceled', 'failed'];

    protected string $timezone = 'UTC';

    /** Skip the 60-second cache (the dashboard's refresh button). */
    protected bool $fresh = false;

    /** Optional fleet (uuid or public id): orders, issues and drivers are limited to its drivers and vehicles. */
    protected ?string $fleetId = null;

    /** The selected fleet's members, resolved once per request: ['drivers' => [...], 'vehicles' => [...]]. */
    protected ?array $members = null;

    public function fresh(bool $fresh = true): static
    {
        $this->fresh = $fresh;

        return $this;
    }

    public function fleet(?string $fleet): static
    {
        $this->fleetId = $fleet ?: null;

        return $this;
    }

    public function get(): array
    {
        $this->timezone = $this->company->timezone ?: (config('app.timezone') ?: 'UTC');

        [$start, $end]   = $this->localRange();
        $days            = $start->diffInDays($end) + 1;
        $prevEnd         = $start->copy()->subSecond();
        $prevStart       = $start->copy()->subDays($days);
        $fleet           = $this->resolveFleet();
        $key             = sprintf('fleetops:dashboard-overview:%s:%s:%s:%s', $this->company->uuid, $start->toDateString(), $end->toDateString(), $fleet->uuid ?? 'all');

        if ($this->fresh) {
            Cache::forget($key);
        }

        return Cache::remember($key, 60, function () use ($start, $end, $prevStart, $prevEnd, $fleet) {
            $utc     = [$start->copy()->utc(), $end->copy()->utc()];
            $prevUtc = [$prevStart->copy()->utc(), $prevEnd->copy()->utc()];

            $orders     = $this->orderCount($utc);
            $prevOrders = $this->orderCount($prevUtc);
            $issues     = $this->issueCount($utc);
            $prevIssues = $this->issueCount($prevUtc);
            $transit    = $this->averageTransitDays($utc);
            $prevTrans  = $this->averageTransitDays($prevUtc);
            $daily      = $this->dailyCounts($start, $end);

            return [
                'range'    => [
                    'start'      => $start->toDateString(),
                    'end'        => $end->toDateString(),
                    'prev_start' => $prevStart->toDateString(),
                    'prev_end'   => $prevEnd->toDateString(),
                    'timezone'   => $this->timezone,
                    'utc_offset' => $start->format('P'),
                ],
                // When these figures were computed (the payload is cached for 60 s): the footer's "last updated".
                'generated_at' => now()->toIso8601String(),
                'fleets'   => $this->fleets(),
                'fleet'    => $fleet ? ['id' => $fleet->uuid, 'name' => $fleet->name, 'drivers' => $this->members['drivers'], 'vehicles' => $this->members['vehicles']] : null,
                'kpis'     => [
                    'orders'         => ['value' => $orders, 'previous' => $prevOrders],
                    'on_time'        => null,
                    'exceptions'     => ['value' => $issues, 'previous' => $prevIssues, 'rate' => $this->rate($issues, $orders), 'previous_rate' => $this->rate($prevIssues, $prevOrders)],
                    'delay_risk'     => null,
                    'transit_days'   => ['value' => $transit, 'previous' => $prevTrans],
                    'drivers_online' => $this->driversOnline(),
                ],
                'pipeline'         => $this->pipeline($utc),
                'exception_types'  => $this->issueTypes($utc, $prevUtc),
                'exceptions_daily' => $daily['issues'],
                'trend'            => [
                    'labels'         => array_keys($daily['orders']),
                    'orders'         => array_values($daily['orders']),
                    'exception_rate' => array_map(fn ($day, $n) => $this->rate($daily['issues'][$day] ?? 0, $n), array_keys($daily['orders']), array_values($daily['orders'])),
                    'on_time_rate'   => null,
                ],
                'delay_risk'       => null,
                'routes_at_risk'   => null,
                'recent_exceptions' => $this->recentIssues(),
            ];
        });
    }

    /** The requested days as local start-of-day .. end-of-day, at most 366 days. */
    protected function localRange(): array
    {
        $end   = Carbon::instance($this->end ?? now())->setTimezone($this->timezone)->endOfDay();
        $start = Carbon::instance($this->start ?? now()->subDays(29))->setTimezone($this->timezone)->startOfDay();

        if ($start->gt($end)) {
            [$start, $end] = [$end->copy()->startOfDay(), $start->copy()->endOfDay()];
        }
        if ($start->diffInDays($end) > 365) {
            $start = $end->copy()->subDays(365)->startOfDay();
        }

        return [$start, $end];
    }

    /** The requested fleet when it belongs to the company; anything else is ignored (all fleets). */
    protected function resolveFleet(): ?object
    {
        if (!$this->fleetId) {
            return null;
        }

        $fleet = DB::table('fleets')->where('company_uuid', $this->company->uuid)->whereNull('deleted_at')
            ->where(fn ($q) => $q->where('uuid', $this->fleetId)->orWhere('public_id', $this->fleetId))
            ->first(['uuid', 'name']);

        if ($fleet) {
            $this->members = [
                'drivers'  => DB::table('fleet_drivers')->where('fleet_uuid', $fleet->uuid)->whereNull('deleted_at')->pluck('driver_uuid')->unique()->values()->all(),
                'vehicles' => DB::table('fleet_vehicles')->where('fleet_uuid', $fleet->uuid)->whereNull('deleted_at')->pluck('vehicle_uuid')->unique()->values()->all(),
            ];
        }

        return $fleet;
    }

    /** Every fleet of the company with its vehicle and driver counts (names repeat, the counts tell them apart). */
    protected function fleets(): array
    {
        // Vehicle count and the first plate (shown next to a repeated name).
        $vehicles = DB::table('fleet_vehicles')
            ->leftJoin('vehicles', fn ($j) => $j->on('vehicles.uuid', '=', 'fleet_vehicles.vehicle_uuid')->whereNull('vehicles.deleted_at'))
            ->whereNull('fleet_vehicles.deleted_at')->groupBy('fleet_vehicles.fleet_uuid')
            ->selectRaw('fleet_vehicles.fleet_uuid, COUNT(DISTINCT fleet_vehicles.vehicle_uuid) as n, MIN(vehicles.plate_number) as plate');
        $drivers  = DB::table('fleet_drivers')->whereNull('deleted_at')->groupBy('fleet_uuid')->selectRaw('fleet_uuid, COUNT(DISTINCT driver_uuid) as n');

        return DB::table('fleets')
            ->leftJoinSub($vehicles, 'fv', 'fv.fleet_uuid', '=', 'fleets.uuid')
            ->leftJoinSub($drivers, 'fd', 'fd.fleet_uuid', '=', 'fleets.uuid')
            ->where('fleets.company_uuid', $this->company->uuid)->whereNull('fleets.deleted_at')
            ->orderBy('fleets.name')
            ->get(['fleets.uuid', 'fleets.name', 'fv.n as vehicles', 'fv.plate', 'fd.n as drivers'])
            ->map(fn ($f) => ['id' => $f->uuid, 'name' => $f->name, 'vehicles' => (int) $f->vehicles, 'drivers' => (int) $f->drivers, 'plate' => $f->plate])->all();
    }

    /** Limit a query to the selected fleet's drivers or vehicles (no fleet selected: unchanged). */
    protected function forFleet($query, string $driverColumn, string $vehicleColumn)
    {
        if ($this->members === null) {
            return $query;
        }

        return $query->where(function ($q) use ($driverColumn, $vehicleColumn) {
            $q->whereIn($driverColumn, $this->members['drivers'] ?: [''])->orWhereIn($vehicleColumn, $this->members['vehicles'] ?: ['']);
        });
    }

    protected function orders()
    {
        return $this->forFleet(DB::table('orders')->where('company_uuid', $this->company->uuid)->whereNull('deleted_at'), 'driver_assigned_uuid', 'vehicle_assigned_uuid');
    }

    protected function issues()
    {
        return $this->forFleet(DB::table('issues')->where('company_uuid', $this->company->uuid)->whereNull('deleted_at'), 'driver_uuid', 'vehicle_uuid');
    }

    protected function orderCount(array $range): int
    {
        return $this->orders()->whereBetween('created_at', $range)->count();
    }

    protected function issueCount(array $range): int
    {
        return $this->issues()->whereBetween('created_at', $range)->count();
    }

    protected function rate(int|float $part, int|float $whole): ?float
    {
        return $whole > 0 ? round($part / $whole * 100, 1) : null;
    }

    /** Dispatch to completion, in days, for orders completed in the range. */
    protected function averageTransitDays(array $range): ?float
    {
        $seconds = $this->forFleet(DB::table('orders'), 'orders.driver_assigned_uuid', 'orders.vehicle_assigned_uuid')
            ->join('tracking_statuses as ts', function ($join) {
                $join->on('ts.tracking_number_uuid', '=', 'orders.tracking_number_uuid')->where('ts.code', 'COMPLETED')->whereNull('ts.deleted_at');
            })
            ->where('orders.company_uuid', $this->company->uuid)
            ->whereNull('orders.deleted_at')
            ->whereNotNull('orders.dispatched_at')
            ->whereBetween('ts.created_at', $range)
            ->whereColumn('ts.created_at', '>=', 'orders.dispatched_at')
            ->avg(DB::raw('TIMESTAMPDIFF(SECOND, orders.dispatched_at, ts.created_at)'));

        return $seconds === null ? null : round($seconds / 86400, 1);
    }

    protected function driversOnline(): array
    {
        $row = DB::table('drivers')
            ->where('company_uuid', $this->company->uuid)
            ->whereNull('deleted_at')
            ->when($this->members !== null, fn ($q) => $q->whereIn('uuid', $this->members['drivers'] ?: ['']))
            ->selectRaw('COUNT(*) as total, SUM(online = 1) as online')
            ->first();

        return ['value' => (int) ($row->online ?? 0), 'total' => (int) ($row->total ?? 0)];
    }

    /** Current status of the orders created in the range, grouped into the four pipeline steps. */
    protected function pipeline(array $range): array
    {
        $byStatus = $this->orders()->whereBetween('created_at', $range)
            ->groupBy('status')->selectRaw('status, COUNT(*) as n')->pluck('n', 'status');

        $steps = array_fill_keys(array_keys(self::PIPELINE), 0);
        foreach ($byStatus as $status => $n) {
            $step = collect(self::PIPELINE)->search(fn ($statuses) => in_array($status, $statuses, true));
            if ($step === false && !in_array($status, self::NOT_IN_TRANSIT, true)) {
                // Custom in-progress activity codes (arrived_port, customs_cleared, …) are on the road.
                $step = 'in_transit';
            }
            if ($step !== false) {
                $steps[$step] += (int) $n;
            }
        }

        $total = array_sum($steps);

        return array_map(fn ($key) => ['key' => $key, 'count' => $steps[$key], 'share' => $this->rate($steps[$key], $total)], array_keys($steps));
    }

    protected function issueTypes(array $range, array $prevRange): array
    {
        $now  = $this->issues()->whereBetween('created_at', $range)->groupBy('type')->selectRaw('type, COUNT(*) as n')->pluck('n', 'type');
        $prev = $this->issues()->whereBetween('created_at', $prevRange)->groupBy('type')->selectRaw('type, COUNT(*) as n')->pluck('n', 'type');

        return $now->keys()->merge($prev->keys())->unique()
            ->map(fn ($type) => ['type' => $type ?: 'other', 'count' => (int) ($now[$type] ?? 0), 'previous' => (int) ($prev[$type] ?? 0)])
            ->filter(fn ($row) => $row['count'] > 0)
            ->sortByDesc('count')
            ->values()
            ->all();
    }

    /** Orders and issues per local day; every day of the range is present. */
    protected function dailyCounts(Carbon $start, Carbon $end): array
    {
        $offset = $start->format('P');
        $range  = [$start->copy()->utc(), $end->copy()->utc()];
        $day    = "DATE(CONVERT_TZ(created_at, '+00:00', '{$offset}'))";

        $orders = $this->orders()->whereBetween('created_at', $range)->groupByRaw($day)->selectRaw("{$day} as d, COUNT(*) as n")->pluck('n', 'd');
        $issues = $this->issues()->whereBetween('created_at', $range)->groupByRaw($day)->selectRaw("{$day} as d, COUNT(*) as n")->pluck('n', 'd');

        $out = ['orders' => [], 'issues' => []];
        for ($d = $start->copy(); $d->lte($end); $d->addDay()) {
            $key                 = $d->toDateString();
            $out['orders'][$key] = (int) ($orders[$key] ?? 0);
            $out['issues'][$key] = (int) ($issues[$key] ?? 0);
        }

        return $out;
    }

    /** The five latest issues, with the linked order's number and pickup → drop-off cities when there is one. */
    protected function recentIssues(): array
    {
        return $this->forFleet(DB::table('issues'), 'issues.driver_uuid', 'issues.vehicle_uuid')
            ->leftJoin('orders', 'orders.uuid', '=', 'issues.order_uuid')
            ->leftJoin('tracking_numbers as tn', 'tn.uuid', '=', 'orders.tracking_number_uuid')
            ->leftJoin('payloads', 'payloads.uuid', '=', 'orders.payload_uuid')
            ->leftJoin('places as pickup', 'pickup.uuid', '=', 'payloads.pickup_uuid')
            ->leftJoin('places as dropoff', 'dropoff.uuid', '=', 'payloads.dropoff_uuid')
            ->where('issues.company_uuid', $this->company->uuid)
            ->whereNull('issues.deleted_at')
            ->orderByDesc('issues.created_at')
            ->limit(5)
            ->get([
                'issues.public_id', 'issues.type', 'issues.category', 'issues.status', 'issues.priority', 'issues.title', 'issues.created_at',
                'orders.public_id as order_id', 'tn.tracking_number', 'pickup.city as pickup_city', 'dropoff.city as dropoff_city',
            ])
            ->map(fn ($row) => [
                'id'           => $row->public_id,
                'type'         => $row->type ?: 'other',
                'category'     => $row->category,
                'status'       => $row->status,
                'priority'     => $row->priority,
                'title'        => $row->title,
                'order'        => $row->tracking_number ?: $row->order_id,
                'route'        => ($row->pickup_city || $row->dropoff_city) ? trim(($row->pickup_city ?: '?') . ' → ' . ($row->dropoff_city ?: '?')) : null,
                'created_at'   => Carbon::parse($row->created_at, 'UTC')->toIso8601String(),
            ])
            ->all();
    }
}
