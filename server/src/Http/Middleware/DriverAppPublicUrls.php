<?php

namespace Fleetbase\FleetOps\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Driver app (/driver/v1) answers: links to this server use the address the phone reached it on.
 *
 * File, photo and signature URLs are built from APP_URL (e.g. http://localhost:8000), which only the
 * server's own machine can open. A phone on the LAN calls http://192.168.1.163:8000, so in this API's
 * JSON the APP_URL origin is replaced by the request's scheme and host. The proxy in front of the
 * application forwards the Host without its port, so the port is the request's when it has one,
 * else APP_URL's. Only this API's responses change: the console, mail and stored data keep APP_URL.
 * The rewritten URL goes only to the caller, so a forged Host header only misleads the forger.
 */
class DriverAppPublicUrls
{
    /** Request attribute with the public origin, for links made after this middleware (bundled assets). */
    public const ORIGIN_ATTRIBUTE = 'fleetops.driver_app.public_origin';

    public function handle(Request $request, Closure $next)
    {
        $from = static::appOrigin(config('app.url'));
        $to   = $from ? static::publicOrigin($request, $from) : null;
        if ($to !== null) {
            $request->attributes->set(static::ORIGIN_ATTRIBUTE, $to);
        }

        $response = $next($request);

        if ($from === null || $to === null || !static::isJson($response)) {
            return $response;
        }

        $content = $response->getContent();
        if (!is_string($content) || $content === '') {
            return $response;
        }

        $rewritten = $to === $from['origin'] ? $content : static::rewrite($content, $from['origin'], $to);
        // links built from the request (pagination) lack the port the proxy dropped
        $requestOrigin = strtolower($request->getSchemeAndHttpHost());
        if ($requestOrigin !== $to && $requestOrigin !== $from['origin']) {
            $rewritten = static::rewrite($rewritten, $requestOrigin, $to);
        }
        if ($rewritten === $content) {
            return $response;
        }

        if ($response instanceof \Symfony\Component\HttpFoundation\JsonResponse) {
            $response->setJson($rewritten); // keeps getData() in step with what is sent
        } else {
            $response->setContent($rewritten);
        }

        return $response;
    }

    /**
     * ['origin' => 'http://localhost:8000', 'scheme', 'host', 'port'] of APP_URL, or null.
     */
    public static function appOrigin(?string $appUrl): ?array
    {
        $parts = $appUrl ? parse_url($appUrl) : false;
        if (!$parts || empty($parts['scheme']) || empty($parts['host'])) {
            return null;
        }

        $port = $parts['port'] ?? null;

        return [
            'origin' => strtolower($parts['scheme']) . '://' . strtolower($parts['host']) . ($port ? ':' . $port : ''),
            'scheme' => strtolower($parts['scheme']),
            'host'   => strtolower($parts['host']),
            'port'   => $port,
        ];
    }

    /**
     * The origin the caller used: its scheme and host, with the Host header's port, else APP_URL's.
     * Null when the host can't be read.
     */
    public static function publicOrigin(Request $request, array $app): ?string
    {
        try {
            $host = strtolower($request->getHost());
        } catch (\Throwable $e) {
            return null; // a malformed Host header
        }
        if ($host === '') {
            return null;
        }

        $header = (string) $request->headers->get('host', '');
        $port   = preg_match('/:(\d+)$/', $header, $match) ? (int) $match[1] : $app['port'];
        $scheme = $request->getScheme();
        $default = $scheme === 'https' ? 443 : 80;
        $hostPart = str_contains($host, ':') && !str_starts_with($host, '[') ? '[' . $host . ']' : $host; // IPv6

        return $scheme . '://' . $hostPart . ($port && (int) $port !== $default ? ':' . $port : '');
    }

    /**
     * Replace the APP_URL origin (plain or JSON-escaped) where it starts a URL, not inside a longer
     * host or port (http://localhost:8000 must not match http://localhost:80001).
     */
    public static function rewrite(string $content, string $from, string $to): string
    {
        foreach ([[$from, $to], [str_replace('/', '\\/', $from), str_replace('/', '\\/', $to)]] as [$search, $replace]) {
            $content = preg_replace('#' . preg_quote($search, '#') . '(?![\w.:-])#i', addcslashes($replace, '\\$'), $content);
        }

        return $content;
    }

    protected static function isJson(Response $response): bool
    {
        return str_contains(strtolower((string) $response->headers->get('Content-Type', '')), 'json');
    }
}
