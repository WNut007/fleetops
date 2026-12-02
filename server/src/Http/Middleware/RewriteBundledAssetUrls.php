<?php

namespace Fleetbase\FleetOps\Http\Middleware;

use Closure;
use Fleetbase\FleetOps\Support\BundledAssets;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\BinaryFileResponse;
use Symfony\Component\HttpFoundation\StreamedResponse;

/**
 * Points upstream flb-assets URLs in JSON responses at the bundled copies (BundledAssets), for every API (console,
 * public, driver app) and for records created later. Stored values are not changed. A response without the bucket
 * name costs one substring check.
 */
class RewriteBundledAssetUrls
{
    public function handle(Request $request, Closure $next)
    {
        $response = $next($request);

        if ($response instanceof StreamedResponse || $response instanceof BinaryFileResponse) {
            return $response;
        }
        if (!str_contains((string) $response->headers->get('Content-Type', ''), 'json')) {
            return $response;
        }

        $content = $response->getContent();
        if (!is_string($content) || !str_contains($content, 'flb-assets')) {
            return $response;
        }

        $response->setContent(BundledAssets::rewrite($content, BundledAssets::baseUrl($request)));

        return $response;
    }
}
