<?php

namespace Fleetbase\FleetOps\Support;

use Illuminate\Http\Request;

/**
 * Replacements for the upstream Fleetbase assets on the flb-assets S3 bucket (vehicle / place marker icons, the default
 * avatar, placeholders). The bucket answers 403 since December 2026, so every stored or default URL that points at it
 * is answered from server/resources/bundled-assets instead. Stored values are left untouched: responses are rewritten
 * on the way out (RewriteBundledAssetUrls) and the files are served by BundledAssetController.
 */
class BundledAssets
{
    /** Public path the bundled files are served under (no API prefix: plain image URLs). */
    public const ROUTE_PREFIX = 'fleetops-assets';

    /**
     * Every URL form the upstream code and data use, plain or JSON-escaped ("https:\/\/…"):
     *   https://flb-assets.s3-ap-southeast-1.amazonaws.com/…   https://flb-assets.s3.ap-southeast-1.amazonaws.com/…
     *   https://s3.ap-southeast-1.amazonaws.com/flb-assets/….
     */
    private const UPSTREAM_PATTERN = '~https?:(\\\\?/)\\\\?/(?:flb-assets\.s3[.-][a-z0-9-]+\.amazonaws\.com|s3[.-][a-z0-9-]+\.amazonaws\.com\\\\?/flb-assets)\\\\?/~i';

    public static function directory(): string
    {
        return realpath(__DIR__ . '/../../resources/bundled-assets') ?: __DIR__ . '/../../resources/bundled-assets';
    }

    /**
     * The API's public origin: APP_URL when it is set (the reverse proxy in front of the API forwards Host without the
     * port, so the request alone gives e.g. http://localhost/ instead of http://localhost:8000/), else the request.
     */
    public static function baseUrl(Request $request): string
    {
        // the driver app: the address the phone reached (see DriverAppPublicUrls)
        $public = $request->attributes->get(\Fleetbase\FleetOps\Http\Middleware\DriverAppPublicUrls::ORIGIN_ATTRIBUTE);
        if (is_string($public) && $public !== '') {
            return rtrim($public, '/') . '/' . static::ROUTE_PREFIX;
        }

        $configured = rtrim((string) config('app.url'), '/');
        $origin     = parse_url($configured, PHP_URL_HOST) ? $configured : rtrim($request->getSchemeAndHttpHost(), '/');

        return $origin . '/' . static::ROUTE_PREFIX;
    }

    /**
     * Points every upstream asset URL in $content at $baseUrl, keeping the rest of the path. A JSON-escaped URL gets a
     * JSON-escaped replacement, so the payload stays valid JSON.
     */
    public static function rewrite(string $content, string $baseUrl): string
    {
        if (!str_contains($content, 'flb-assets')) {
            return $content;
        }

        $escapedBase = str_replace('/', '\/', $baseUrl);

        return preg_replace_callback(
            static::UPSTREAM_PATTERN,
            fn (array $match) => ($match[1] === '/' ? $baseUrl : $escapedBase) . ($match[1] === '/' ? '/' : '\/'),
            $content
        ) ?? $content;
    }

    /** True for a URL on the upstream bucket (plain form). */
    public static function isUpstream(?string $url): bool
    {
        return is_string($url) && preg_match(static::UPSTREAM_PATTERN, $url) === 1;
    }

    /**
     * The bundled file that stands in for an upstream path such as "static/vehicle-icons/mini_bus.svg". Vehicle icons
     * map by name to one of the drawings (unknown names: car); everything else maps by kind to a neutral placeholder.
     */
    public static function fileFor(string $path): string
    {
        $path = strtolower(ltrim(str_replace('\\', '/', $path), '/'));

        if (preg_match('~(?:^|/)vehicle-icons/([a-z0-9_-]+)\.(?:svg|png)$~', $path, $match)) {
            $kind = static::vehicleIcons()[$match[1]] ?? 'car';

            return 'vehicle-' . $kind . '.svg';
        }
        if (str_contains($path, 'place-icons/')) {
            return 'place.svg';
        }
        if (str_contains($path, 'no-avatar') || str_contains($path, 'avatar')) {
            return 'avatar.svg';
        }
        if (str_contains($path, 'parcels/') || str_contains($path, 'package')) {
            return 'package.svg';
        }

        return 'image.svg';
    }

    /** @return array<string, string> upstream vehicle icon name => drawing */
    public static function vehicleIcons(): array
    {
        static $map = null;
        if ($map === null) {
            $json = @file_get_contents(static::directory() . '/map.json');
            $map  = (array) data_get(json_decode($json ?: '{}', true), 'vehicleIcons', []);
        }

        return $map;
    }
}
