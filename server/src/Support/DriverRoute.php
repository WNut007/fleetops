<?php

namespace Fleetbase\FleetOps\Support;

use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Tracking\TrackingContext;
use Fleetbase\FleetOps\Tracking\TrackingContextBuilder;
use Fleetbase\FleetOps\Tracking\TrackingOptions;
use Fleetbase\FleetOps\Tracking\TrackingProviderManager;
use Fleetbase\FleetOps\Tracking\TrackingProviderResult;
use Fleetbase\FleetOps\Tracking\TrackingStop;
use Fleetbase\LaravelMysqlSpatial\Types\Point;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Cache;

/**
 * The road route through an order's stops in their order, for the driver app
 * (GET /driver/v1/orders/{id}/route). It uses the organization's routing engine
 * through the tracking providers (Valhalla, a private OSRM or Google, with the
 * straight-line estimate last), so no routing key ever goes to the app.
 *
 * The answer is cached per order, keyed by the start point and the stops (place,
 * position, finished or not): a finished stop or a new start makes a new route.
 */
class DriverRoute
{
    /** The start point is rounded to 4 decimals (about 11 m), so a waiting driver reuses the route. */
    public const FROM_PRECISION = 4;

    /** A straight-line answer (no road engine answered) is kept only briefly. */
    public const ESTIMATE_CACHE_TTL = 60;

    public function __construct(
        protected TrackingContextBuilder $builder,
        protected TrackingProviderManager $manager,
    ) {
    }

    /**
     * The route, or null when fewer than two points can be routed (no start point and one stop,
     * or stops without a location).
     */
    public function forOrder(Order $order, ?Point $from = null, bool $remainingOnly = false): ?array
    {
        $options = TrackingOptions::fromArray([], $order->company_uuid);
        $stops   = static::routedStops($this->builder->build($order, $options)->stops, $remainingOnly);
        $from    = $from ? new Point(round($from->getLat(), static::FROM_PRECISION), round($from->getLng(), static::FROM_PRECISION)) : null;

        if ($stops->count() + ($from ? 1 : 0) < 2) {
            return null;
        }

        $key    = static::cacheKey($order, $from, $stops, $options);
        $cached = Cache::get($key);
        if (is_array($cached)) {
            return $cached;
        }

        $context = new TrackingContext(
            order: $order,
            payload: $order->payload,
            driver: null,
            origin: $from,
            driverLocation: $from,
            stops: $stops,
            completedStops: collect(),
            remainingStops: $stops,
            activeStop: null,
            nextStop: null,
            driverLocationAgeSeconds: null,
        );

        $result = $this->manager->track($context, $options);
        $route  = static::present($order, $from, $stops, $result);
        // provider "none": no engine answered at all; never cached, so the next call tries again
        if ($result->provider !== 'none') {
            Cache::put($key, $route, $route['road'] ? max($options->routeCacheTtlSeconds, 60) : static::ESTIMATE_CACHE_TTL);
        }

        return $route;
    }

    /**
     * The order's stops in order (pickup, waypoints, dropoff) that have a location; with
     * $remainingOnly, only the unfinished ones.
     */
    public static function routedStops(Collection $stops, bool $remainingOnly = false): Collection
    {
        return $stops
            ->filter(fn (TrackingStop $stop) => $stop->point() !== null && (!$remainingOnly || !$stop->completed))
            ->values();
    }

    /**
     * "lat,lng" → a point, or null when the text is not a valid position.
     */
    public static function parseFrom(?string $text): ?Point
    {
        $parts = array_map('trim', explode(',', (string) $text));
        if (count($parts) !== 2 || !is_numeric($parts[0]) || !is_numeric($parts[1])) {
            return null;
        }

        [$lat, $lng] = [(float) $parts[0], (float) $parts[1]];
        if (!is_finite($lat) || !is_finite($lng) || $lat < -90 || $lat > 90 || $lng < -180 || $lng > 180 || ($lat == 0.0 && $lng == 0.0)) {
            return null;
        }

        return new Point($lat, $lng);
    }

    /**
     * The app's view of a provider result: totals, the line, the routed stops and one leg per
     * pair of consecutive points (leg 0 starts at "from" when a start point was given).
     */
    public static function present(Order $order, ?Point $from, Collection $stops, TrackingProviderResult $result): array
    {
        $labels = $stops->map(fn (TrackingStop $stop) => $stop->publicId)->all();
        if ($from) {
            array_unshift($labels, 'from');
        }

        $points = $stops->map(fn (TrackingStop $stop) => static::lngLat($stop->point()))->all();
        if ($from) {
            array_unshift($points, static::lngLat($from));
        }

        $road     = !in_array($result->provider, ['calculated', 'none'], true) && filled($result->polyline);
        $polyline = $road ? $result->polyline : null;

        $legs = [];
        foreach (array_values($result->legs) as $index => $leg) {
            if (!isset($labels[$index + 1])) {
                break;
            }
            $legs[] = [
                'index'      => $index,
                'from'       => $labels[$index],
                'to'         => $labels[$index + 1],
                'distance_m' => static::whole(data_get($leg, 'distance_m')),
                'duration_s' => static::whole(data_get($leg, 'duration_s')),
            ];
        }

        return [
            'order'       => $order->public_id,
            'provider'    => $result->provider,
            'road'        => $road,
            'distance_m'  => static::whole($result->distanceMeters),
            'duration_s'  => static::whole($result->durationSeconds),
            'polyline'    => $polyline,
            // the road line as [lng, lat]; a straight-line estimate gives the points themselves
            'coordinates' => $polyline ? static::decodePolyline($polyline) : ($result->provider === 'none' ? [] : $points),
            'from'        => $from ? static::lngLat($from) : null,
            'stops'       => $stops->map(fn (TrackingStop $stop) => [
                'id'          => $stop->publicId,
                'sequence'    => $stop->sequence,
                'type'        => $stop->type,
                'name'        => data_get($stop->place, 'name'),
                'complete'    => $stop->completed,
                'coordinates' => static::lngLat($stop->point()),
            ])->all(),
            'legs'        => $legs,
            'warnings'    => array_values(array_diff($result->warnings, ['no_live_traffic'])),
            'computed_at' => now()->toIso8601String(),
        ];
    }

    /**
     * A Google encoded polyline (precision 5, latitude first) → [[lng, lat], …].
     */
    public static function decodePolyline(string $polyline, int $precision = 5): array
    {
        $coordinates = [];
        $factor      = 10 ** $precision;
        $length      = strlen($polyline);
        $index       = 0;
        $lat         = 0;
        $lng         = 0;

        while ($index < $length) {
            foreach (['lat', 'lng'] as $axis) {
                $shift  = 0;
                $result = 0;
                do {
                    if ($index >= $length) {
                        return $coordinates;
                    }
                    $byte = ord($polyline[$index++]) - 63;
                    $result |= ($byte & 0x1F) << $shift;
                    $shift += 5;
                } while ($byte >= 0x20);

                $delta = ($result & 1) ? ~($result >> 1) : ($result >> 1);
                $axis === 'lat' ? $lat += $delta : $lng += $delta;
            }

            $coordinates[] = [round($lng / $factor, $precision), round($lat / $factor, $precision)];
        }

        return $coordinates;
    }

    protected static function cacheKey(Order $order, ?Point $from, Collection $stops, TrackingOptions $options): string
    {
        return 'fleetops:driver-route:' . $order->uuid . ':' . md5(json_encode([
            'provider' => $options->provider,
            'from'     => $from ? static::lngLat($from) : null,
            'stops'    => $stops->map(fn (TrackingStop $stop) => [$stop->uuid, $stop->sequence, $stop->completed, static::lngLat($stop->point())])->all(),
        ]));
    }

    protected static function lngLat(?Point $point): ?array
    {
        return $point ? [(float) $point->getLng(), (float) $point->getLat()] : null;
    }

    protected static function whole($value): ?int
    {
        return is_numeric($value) ? (int) round((float) $value) : null;
    }
}
