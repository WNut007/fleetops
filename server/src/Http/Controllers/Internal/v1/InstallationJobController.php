<?php

namespace Fleetbase\FleetOps\Http\Controllers\Internal\v1;

use Fleetbase\FleetOps\Models\InstallationJob;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Support\Installations;
use Fleetbase\FleetOps\Traits\AuthorizesMethods;
use Illuminate\Http\Request;
use Illuminate\Routing\Controller;
use Illuminate\Support\Facades\DB;

/**
 * The installation jobs of an order, for the order's "งานติดตั้ง" tab in the console.
 */
class InstallationJobController extends Controller
{
    use AuthorizesMethods;

    public function __construct()
    {
        $this->authorizeMethods([
            'forOrder' => 'fleet-ops view order',
            'update'   => 'fleet-ops update order',
        ]);
    }

    /** GET orders/{id}/installations */
    public function forOrder(string $id)
    {
        $order = Order::where('company_uuid', session('company'))
            ->where(fn ($query) => $query->where('uuid', $id)->orWhere('public_id', $id))
            ->first();
        if (!$order) {
            return response()->error('Order not found.', 404);
        }

        return response()->json(['installations' => Installations::forOffice($order)]);
    }

    /**
     * PUT installation-jobs/{id} {job_type?, scheduled_at?, contractor_vendor_uuid?, notes?, crew?}
     * — the crew list replaces the crew. Only until the work starts.
     */
    public function update(Request $request, string $id)
    {
        $job = InstallationJob::where('company_uuid', session('company'))
            ->where(fn ($query) => $query->where('uuid', $id)->orWhere('public_id', $id))
            ->first();
        if (!$job) {
            return response()->error('Installation job not found.', 404);
        }
        if (!$job->isEditable()) {
            return response()->error(Installations::inputMessage('locked'), 422);
        }

        [$attributes, $error] = Installations::jobAttributes($request->only(['job_type', 'scheduled_at', 'contractor_vendor_uuid', 'notes']), (string) session('company'));
        if ($error) {
            return response()->error(Installations::inputMessage($error), 422);
        }

        DB::transaction(function () use ($request, $job, $attributes) {
            $job->update($attributes);
            if ($request->has('crew')) {
                Installations::syncCrew($job, Installations::crewInput($request->input('crew')), true);
            }
        });

        return response()->json([
            'installation' => collect(Installations::forOffice($job->order))->firstWhere('uuid', $job->uuid),
        ]);
    }
}
