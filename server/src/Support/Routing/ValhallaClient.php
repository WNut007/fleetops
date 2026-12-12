<?php

namespace Fleetbase\FleetOps\Support\Routing;

use Fleetbase\LaravelMysqlSpatial\Types\Point;
use Fleetbase\Models\Setting;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;

/**
 * Minimal client for a Valhalla routing server's `/route` endpoint.
 *
 * The server is the one the Valhalla extension is configured with, resolved the
 * same way: the organization's own `valhalla` setting, then the system setting
 * from Admin → Fleet-Ops → Routing, then `fleetops.valhalla.*` (VALHALLA_HOST /
 * VALHALLA_BASE_URI / VALHALLA_API_KEY). The key is sent as the `X-Api-Key` header.
 * An organization host must pass the HostPolicy (public addresses only, unless
 * VALHALLA_ALLOW_PRIVATE_HOSTS is set), or the organization override is ignored.
 */
class ValhallaClient
{
    /**
     * Public community servers. Their usage policies do not allow production
     * traffic, so they never count as a configured server.
     */
    public const PUBLIC_HOSTS = ['valhalla1.openstreetmap.de', 'valhalla2.openstreetmap.de'];

    public const CACHE_TTL = 30;

    /** Which profiles the last matrices() call served from the cache (hit) and fetched (miss). */
    public static array $lastCache = ['hit' => [], 'miss' => []];

    /**
     * The first usable host with the key configured beside it, or null when
     * only a public server (or nothing) is configured.
     *
     * @return array{host: string, api_key: ?string}|null
     */
    public static function connection(?string $companyUuid = null): ?array
    {
        $settings = Cache::remember('fleetops:valhalla-connection:' . ($companyUuid ?? 'system'), static::CACHE_TTL, function () use ($companyUuid) {
            return [
                static::organizationLevel(static::lookup(fn () => Setting::lookupForCompany($companyUuid, 'valhalla', []))),
                static::lookup(fn () => Setting::lookup('valhalla', [])),
            ];
        });

        foreach ([...$settings, ['api_host' => config('fleetops.valhalla.host'), 'api_key' => config('fleetops.valhalla.api_key')]] as $level) {
            $host = rtrim(trim((string) data_get($level, 'api_host')), '/');
            if (static::isPrivateHost($host)) {
                return ['host' => $host, 'api_key' => data_get($level, 'api_key') ?: null];
            }
        }

        return null;
    }

    public static function isConfigured(?string $companyUuid = null): bool
    {
        return static::connection($companyUuid) !== null;
    }

    public static function isPrivateHost(?string $host): bool
    {
        $hostname = parse_url((string) $host, PHP_URL_HOST);

        return filled($hostname) && !in_array(strtolower($hostname), static::PUBLIC_HOSTS, true);
    }

    /**
     * Routes through the given points in order and returns Valhalla's `trip`
     * (summary length in kilometres, time in seconds, and one entry per leg).
     *
     * @param Point[] $points
     *
     * @throws \RuntimeException when no server is configured, the server fails or it finds no route
     */
    public static function route(array $points, array $options = [], ?string $companyUuid = null): array
    {
        $connection = static::connection($companyUuid);
        if (!$connection) {
            throw new \RuntimeException('No Valhalla server is configured.');
        }

        $request = Http::timeout((int) config('fleetops.valhalla.timeout', 5))->acceptJson();
        if ($connection['api_key']) {
            $request = $request->withHeaders(['X-Api-Key' => $connection['api_key']]);
        }

        $response = $request->post($connection['host'] . '/route', array_merge([
            'locations'       => array_map(fn (Point $point) => ['lat' => $point->getLat(), 'lon' => $point->getLng()], array_values($points)),
            'costing'         => config('fleetops.valhalla.costing', 'auto'),
            'units'           => 'kilometers',
            'directions_type' => 'none',
            'shape_format'    => 'polyline6',
        ], $options));

        if (!$response->successful()) {
            throw new \RuntimeException('Valhalla request failed with status ' . $response->status() . ': ' . data_get($response->json(), 'error', 'unknown error'));
        }

        $trip = data_get($response->json(), 'trip');
        if (!is_array($trip) || (int) data_get($trip, 'status', -1) !== 0) {
            throw new \RuntimeException('Valhalla returned no route.');
        }

        return $trip;
    }

    /**
     * Travel-time and distance tables for route planning, one per costing, fetched in parallel.
     *
     * Each table is square over $locations ([lng, lat] pairs). A cell Valhalla cannot route is null.
     * Times are seconds, distances metres.
     *
     * @param array<int, array{0: float, 1: float}> $locations
     * @param string[]                             $costings
     *
     * @return array<string, array{durations: array, distances: array}>
     *
     * @throws \RuntimeException when no server is configured or a request fails
     */
    public static function matrices(array $locations, array $costings, ?string $companyUuid = null): array
    {
        $connection = static::connection($companyUuid);
        if (!$connection) {
            throw new \RuntimeException('No Valhalla server is configured.');
        }

        $points   = array_map(fn (array $l) => ['lon' => (float) $l[0], 'lat' => (float) $l[1]], array_values($locations));
        $costings = array_values(array_unique($costings));
        $timeout  = (int) config('fleetops.valhalla.matrix_timeout', 20);

        // Same server, profile and point list (in the same order) -> the same table: served from the cache.
        $ttl      = (int) config('fleetops.valhalla.matrix_cache_ttl', 21600);
        $cacheKey = fn (string $costing) => 'fleetops:valhalla-matrix:' . sha1(json_encode([$connection['host'], $costing, $points]));
        $tables   = [];
        if ($ttl > 0) {
            foreach ($costings as $costing) {
                $cached = Cache::get($cacheKey($costing));
                if (is_array($cached) && isset($cached['durations'], $cached['distances'])) {
                    $tables[$costing] = $cached;
                }
            }
        }
        $missing           = array_values(array_diff($costings, array_keys($tables)));
        static::$lastCache = ['hit' => array_keys($tables), 'miss' => $missing];
        if (!$missing) {
            return static::inOrder($tables, $costings);
        }

        $responses = Http::pool(function ($pool) use ($missing, $connection, $points, $timeout) {
            foreach ($missing as $costing) {
                $request = $pool->as($costing)->timeout($timeout)->acceptJson();
                if ($connection['api_key']) {
                    $request = $request->withHeaders(['X-Api-Key' => $connection['api_key']]);
                }
                $request->post($connection['host'] . '/sources_to_targets', [
                    'sources' => $points,
                    'targets' => $points,
                    'costing' => $costing,
                    'units'   => 'kilometers',
                ]);
            }
        });

        foreach ($missing as $costing) {
            $response = $responses[$costing] ?? null;
            if (!$response instanceof \Illuminate\Http\Client\Response || !$response->successful()) {
                $status = $response instanceof \Illuminate\Http\Client\Response ? $response->status() : 'no response';
                throw new \RuntimeException("Valhalla distance table ({$costing}) failed: {$status}");
            }
            $rows = data_get($response->json(), 'sources_to_targets');
            if (!is_array($rows)) {
                throw new \RuntimeException("Valhalla distance table ({$costing}) returned no table.");
            }
            $durations = [];
            $distances = [];
            foreach ($rows as $i => $row) {
                foreach ($row as $j => $cell) {
                    $time               = data_get($cell, 'time');
                    $km                 = data_get($cell, 'distance');
                    $durations[$i][$j]  = $time === null ? null : (int) round($time);
                    $distances[$i][$j]  = $km === null ? null : (int) round($km * 1000);
                }
            }
            $tables[$costing] = ['durations' => $durations, 'distances' => $distances];
            if ($ttl > 0) {
                Cache::put($cacheKey($costing), $tables[$costing], $ttl);
            }
        }

        return static::inOrder($tables, $costings);
    }

    /** Tables keyed by profile in the order the profiles were asked for. */
    protected static function inOrder(array $tables, array $costings): array
    {
        $out = [];
        foreach ($costings as $costing) {
            $out[$costing] = $tables[$costing];
        }

        return $out;
    }

    /**
     * An organization override whose host the server must not call (a private,
     * loopback or metadata address) is dropped with its key, so the system
     * server is used instead.
     */
    protected static function organizationLevel(array $settings): array
    {
        $host = trim((string) data_get($settings, 'api_host'));
        if ($host === '') {
            return $settings;
        }

        $allowPrivateHosts = filter_var(config('fleetops.valhalla.allow_private_hosts', false), FILTER_VALIDATE_BOOLEAN);

        return HostPolicy::allows($host, $allowPrivateHosts) ? $settings : [];
    }

    protected static function lookup(callable $lookup): array
    {
        try {
            $settings = $lookup();
        } catch (\Throwable) {
            $settings = [];
        }

        return is_array($settings) ? $settings : [];
    }
}
