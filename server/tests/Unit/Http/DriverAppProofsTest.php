<?php

use Fleetbase\FleetOps\Http\Controllers\DriverApp\v1\DriverAppController;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Models\Proof;
use Fleetbase\Models\File;
use Illuminate\Support\Carbon;

/**
 * GET /driver/v1/orders/{id}/proofs: each proof names what it proves (subject_uuid as stored, and the
 * stop's place id) and how it was taken (as pod_method).
 */
class FleetOpsDriverProofFileFake extends File
{
    public function getAttribute($key)
    {
        return $this->attributes[$key] ?? null;
    }
}

class FleetOpsDriverProofFake extends Proof
{
    public function getAttribute($key)
    {
        if ($key === 'file_url') {
            return $this->getRelation('file')?->getAttribute('url');
        }
        if ($key === 'created_at') {
            return isset($this->attributes['created_at']) ? Carbon::parse($this->attributes['created_at']) : null;
        }

        return $this->relationLoaded($key) ? $this->getRelation($key) : ($this->attributes[$key] ?? null);
    }
}

function fleetops_driver_proof(string $subjectUuid, ?string $fileType): Proof
{
    $proof = new FleetOpsDriverProofFake();
    $proof->setRawAttributes(['public_id' => 'proof_' . substr(md5($subjectUuid . $fileType), 0, 8), 'subject_uuid' => $subjectUuid, 'remarks' => 'ok', 'created_at' => '2026-12-07 10:00:00'], true);
    $file = null;
    if ($fileType) {
        $file = new FleetOpsDriverProofFileFake();
        $file->setRawAttributes(['type' => $fileType, 'url' => "https://files.test/{$fileType}.png"], true);
    }
    $proof->setRelation('file', $file);

    return $proof;
}

test('a stop proof names the stop by its place id, whether stored against the marker or the place', function () {
    $order = new Order();
    $order->setRawAttributes(['uuid' => 'order-uuid', 'public_id' => 'order_x'], true);
    $stopOf = ['marker-2' => 'place_two', 'place-2' => 'place_two', 'place-3' => 'place_three'];

    $byMarker = DriverAppController::presentProof($order, fleetops_driver_proof('marker-2', 'signature'), $stopOf);
    $byPlace  = DriverAppController::presentProof($order, fleetops_driver_proof('place-3', 'photo'), $stopOf);
    $forOrder = DriverAppController::presentProof($order, fleetops_driver_proof('order-uuid', null), $stopOf);

    expect($byMarker)->toMatchArray(['order_id' => 'order_x', 'subject_uuid' => 'marker-2', 'subject_type' => 'stop', 'stop' => 'place_two', 'method' => 'signature', 'url' => 'https://files.test/signature.png', 'remarks' => 'ok'])
        ->and($byMarker['created_at'])->toStartWith('2026-12-07T10:00:00')
        ->and($byPlace)->toMatchArray(['subject_uuid' => 'place-3', 'stop' => 'place_three', 'method' => 'photo'])
        ->and($forOrder)->toMatchArray(['subject_uuid' => 'order-uuid', 'subject_type' => 'order', 'stop' => null, 'method' => 'scan', 'url' => null]);
});
