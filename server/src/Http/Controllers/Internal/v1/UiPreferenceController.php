<?php

namespace Fleetbase\FleetOps\Http\Controllers\Internal\v1;

use Fleetbase\FleetOps\Support\NavOrderPreference;
use Fleetbase\Http\Controllers\Controller;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The signed-in user's own console menu order (docs/cc-menu-redesign.md §4). Reads and writes only that user's
 * `users.options` (no migration: the column exists in core-api), so every user may save it without the
 * `iam update user` permission that PATCH users/{id} needs.
 */
class UiPreferenceController extends Controller
{
    /** GET fleet-ops/int/v1/ui-preferences/nav-order: {order: {...}|null}. */
    public function navOrder(Request $request): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['error' => 'Unauthenticated.'], 401);
        }

        return response()->json(['order' => NavOrderPreference::fromOptions($user->options)]);
    }

    /** PUT fleet-ops/int/v1/ui-preferences/nav-order with {order: {...}|null}; null clears it (reset to default). */
    public function saveNavOrder(Request $request): JsonResponse
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['error' => 'Unauthenticated.'], 401);
        }

        $payload = $request->input('order');
        $order = null;
        if ($payload !== null) {
            $order = NavOrderPreference::sanitize($payload);
            if ($order === null) {
                return response()->json(['error' => 'Invalid menu order.'], 422);
            }
        }

        $user->forceFill(['options' => NavOrderPreference::withOrder($user->options, $order)]);
        $user->saveQuietly();

        return response()->json(['order' => $order]);
    }
}
