<?php

namespace Fleetbase\FleetOps\Http\Controllers\Public;

use Fleetbase\FleetOps\Support\BundledAssets;
use Illuminate\Routing\Controller;
use Symfony\Component\HttpFoundation\BinaryFileResponse;

/**
 * Serves the bundled stand-ins for the upstream flb-assets files (see BundledAssets). Public, read-only, cacheable:
 * every path resolves to one of a fixed set of files, so nothing outside the bundle can be reached.
 */
class BundledAssetController extends Controller
{
    public function show(string $path): BinaryFileResponse
    {
        $file = BundledAssets::directory() . DIRECTORY_SEPARATOR . BundledAssets::fileFor($path);

        return response()->file($file, [
            'Content-Type'           => 'image/svg+xml',
            'Cache-Control'          => 'public, max-age=86400',
            'X-Content-Type-Options' => 'nosniff',
        ]);
    }
}
