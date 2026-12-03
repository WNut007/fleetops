<?php

namespace Fleetbase\FleetOps\Support;

use Fleetbase\FleetOps\Models\Driver;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Models\Place;
use Fleetbase\FleetOps\Models\TrackingNumber;
use Fleetbase\FleetOps\Models\Vehicle;

/**
 * The live map search box (phase 3 part 4): vehicles (plate, name, code, VIN), drivers (name, phone, code), orders
 * (tracking number, public / internal id) and places (name, street), at most `limit` per group. Partial match,
 * case-insensitive (the columns use a case-insensitive collation), Thai and English. Every group is scoped to the
 * company and to the user's permissions (`fleet-ops list <resource>` directives); a group the user may not list
 * comes back empty. Each item carries only what the dropdown and the map need.
 */
class LiveSearch
{
    public const MIN_LENGTH    = 2;
    public const DEFAULT_LIMIT = 5;
    public const MAX_LIMIT     = 10;

    public static function run(string $companyUuid, string $query, int $limit = self::DEFAULT_LIMIT): array
    {
        $query = trim($query);
        $limit = max(1, min($limit, static::MAX_LIMIT));
        $empty = ['vehicles' => [], 'drivers' => [], 'orders' => [], 'places' => []];

        if (mb_strlen($query) < static::MIN_LENGTH) {
            return $empty;
        }

        $like = '%' . addcslashes($query, '%_\\') . '%';

        return [
            'vehicles' => Authorization::canAny('list vehicle') ? static::vehicles($companyUuid, $like, $limit) : [],
            'drivers'  => Authorization::canAny('list driver') ? static::drivers($companyUuid, $like, $limit, static::phoneLike($query)) : [],
            'orders'   => Authorization::canAny('list order') ? static::orders($companyUuid, $like, $limit) : [],
            'places'   => Authorization::canAny('list place') ? static::places($companyUuid, $like, $limit) : [],
        ];
    }

    /** [lat, lng] of a point column, null when missing or 0,0. */
    public static function latLng($point): ?array
    {
        if (!$point || !method_exists($point, 'getLat')) {
            return null;
        }
        $lat = (float) $point->getLat();
        $lng = (float) $point->getLng();

        return ($lat === 0.0 && $lng === 0.0) ? null : [$lat, $lng];
    }

    protected static function vehicles(string $company, string $like, int $limit): array
    {
        return Vehicle::where('company_uuid', $company)
            ->where(function ($q) use ($like) {
                $q->where('plate_number', 'like', $like)
                    ->orWhere('name', 'like', $like)
                    ->orWhere('internal_id', 'like', $like)
                    ->orWhere('call_sign', 'like', $like)
                    ->orWhere('public_id', 'like', $like)
                    ->orWhere('vin', 'like', $like)
                    ->orWhereRaw("CONCAT_WS(' ', make, model) like ?", [$like]);
            })
            ->applyDirectivesForPermissions('fleet-ops list vehicle')
            ->with(['driver.user:uuid,name'])
            ->orderBy('plate_number')
            ->limit($limit)
            ->get()
            ->map(fn (Vehicle $v) => [
                'id'          => $v->public_id,
                'uuid'        => $v->uuid,
                'name'        => $v->display_name,
                'plate'       => $v->plate_number,
                'code'        => $v->internal_id ?: $v->call_sign,
                'driver_name' => data_get($v, 'driver.user.name'),
                'online'      => (bool) $v->online,
                'speed'       => $v->speed !== null ? (float) $v->speed : null,
                'location'    => static::latLng($v->location),
            ])
            ->values()
            ->all();
    }

    /** A Thai-style phone query ("0822…") also matches numbers stored as +66822…: the digits without the leading 0. */
    public static function phoneLike(string $query): ?string
    {
        $digits = preg_replace('/[\s\-]/', '', $query);

        return preg_match('/^0\d{2,}$/', $digits) ? '%' . substr($digits, 1) . '%' : null;
    }

    protected static function drivers(string $company, string $like, int $limit, ?string $phoneLike = null): array
    {
        return Driver::where('drivers.company_uuid', $company)
            ->where(function ($q) use ($like, $phoneLike) {
                $q->where('drivers.internal_id', 'like', $like)
                    ->orWhere('drivers.public_id', 'like', $like)
                    ->orWhereHas('user', function ($u) use ($like, $phoneLike) {
                        $u->where('name', 'like', $like)->orWhere('phone', 'like', $like);
                        if ($phoneLike) {
                            $u->orWhere('phone', 'like', $phoneLike);
                        }
                    });
            })
            ->applyDirectivesForPermissions('fleet-ops list driver')
            ->with(['user:uuid,name,phone', 'vehicle:uuid,name,plate_number,make,model,year'])
            ->limit($limit)
            ->get()
            ->map(fn (Driver $d) => [
                'id'           => $d->public_id,
                'uuid'         => $d->uuid,
                'name'         => data_get($d, 'user.name'),
                'phone'        => data_get($d, 'user.phone'),
                'code'         => $d->internal_id,
                'vehicle_name' => $d->vehicle ? ($d->vehicle->display_name ?: $d->vehicle->plate_number) : null,
                'online'       => (bool) $d->online,
                'speed'        => $d->speed !== null ? (float) $d->speed : null,
                'location'     => static::latLng($d->location),
            ])
            ->values()
            ->all();
    }

    protected static function orders(string $company, string $like, int $limit): array
    {
        // Tracking numbers first (one indexed-company scan of a narrow table), then the orders by uuid or id.
        $trackingUuids = TrackingNumber::where('company_uuid', $company)
            ->where('tracking_number', 'like', $like)
            ->limit($limit * 2)
            ->pluck('uuid');

        $orders = Order::where('orders.company_uuid', $company)
            ->where(function ($q) use ($like, $trackingUuids) {
                $q->where('orders.public_id', 'like', $like)
                    ->orWhere('orders.internal_id', 'like', $like);
                if ($trackingUuids->isNotEmpty()) {
                    $q->orWhereIn('orders.tracking_number_uuid', $trackingUuids);
                }
            })
            ->applyDirectivesForPermissions('fleet-ops list order')
            ->with([
                'trackingNumber:uuid,tracking_number',
                'payload.pickup',
                'payload.dropoff',
                'payload.waypoints',
                'vehicleAssigned:uuid,public_id,name,plate_number,make,model,year,location,online,speed',
                'driverAssigned.user:uuid,name',
            ])
            ->orderByDesc('orders.created_at')
            ->limit($limit)
            ->get();

        return $orders->map(function (Order $o) {
            $vehicle = $o->vehicleAssigned;
            $driver  = $o->driverAssigned;

            return [
                'id'       => $o->public_id,
                'uuid'     => $o->uuid,
                'tracking' => data_get($o, 'trackingNumber.tracking_number'),
                'internal' => $o->internal_id,
                'status'   => $o->status,
                'vehicle'  => $vehicle ? [
                    'id'       => $vehicle->public_id,
                    'uuid'     => $vehicle->uuid,
                    'name'     => $vehicle->display_name,
                    'plate'    => $vehicle->plate_number,
                    'location' => static::latLng($vehicle->location),
                ] : null,
                'driver_uuid' => $o->driver_assigned_uuid,
                'driver_name' => data_get($driver, 'user.name'),
                'stops'       => static::stops($o),
            ];
        })->values()->all();
    }

    /** Pickup, waypoints, dropoff with what the stop markers and their tooltips show. */
    protected static function stops(Order $order): array
    {
        $payload = $order->payload;
        if (!$payload) {
            return [];
        }

        $stop = fn ($place, string $role, ?int $number = null) => $place ? array_filter([
            'role'     => $role,
            'number'   => $number,
            'name'     => $place->name,
            'street1'  => $place->street1,
            'district' => $place->district,
            'city'     => $place->city,
            'address'  => $place->address,
            'location' => static::latLng($place->location),
        ], fn ($value) => $value !== null) : null;

        $stops = [$stop($payload->pickup, 'pickup')];
        foreach (($payload->waypoints ?? collect())->values() as $i => $waypoint) {
            $stops[] = $stop($waypoint, 'waypoint', $i + 1);
        }
        $stops[] = $stop($payload->dropoff, 'dropoff');

        return array_values(array_filter($stops, fn ($s) => $s && isset($s['location'])));
    }

    protected static function places(string $company, string $like, int $limit): array
    {
        return Place::where('company_uuid', $company)
            ->where(function ($q) use ($like) {
                $q->where('name', 'like', $like)
                    ->orWhere('street1', 'like', $like)
                    ->orWhere('public_id', 'like', $like);
            })
            ->applyDirectivesForPermissions('fleet-ops list place')
            // places the map can show first: some imported places sit at 0,0 (no position)
            ->orderByRaw('(location IS NULL OR (ST_X(location) = 0 AND ST_Y(location) = 0))')
            ->orderBy('name')
            ->limit($limit)
            ->get()
            ->map(fn (Place $p) => [
                'id'       => $p->public_id,
                'uuid'     => $p->uuid,
                'name'     => $p->name ?: $p->street1,
                'address'  => $p->address,
                'type'     => $p->type,
                'location' => static::latLng($p->location),
            ])
            ->values()
            ->all();
    }
}
