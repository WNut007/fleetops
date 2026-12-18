<?php

namespace Fleetbase\FleetOps\Models;

use Fleetbase\Casts\Json;
use Fleetbase\Models\Model;
use Fleetbase\Traits\HasPublicId;
use Fleetbase\Traits\HasUuid;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

/**
 * The installation work at one stop of an order. Its status follows the order flow's steps at that
 * stop; the order keeps its own, order-level status.
 */
class InstallationJob extends Model
{
    use HasUuid;
    use HasPublicId;

    public const TYPES          = ['install', 'remove', 'repair'];
    public const STATUSES       = ['pending', 'arrived', 'delivered', 'installing', 'installed', 'accepted', 'accepted_with_notes', 'failed'];
    public const CLOSED         = ['accepted', 'accepted_with_notes', 'failed'];
    public const STAGES         = ['before', 'during', 'after', 'problem'];
    public const FAILED_REASONS = ['customer_absent', 'site_not_ready', 'goods_damaged', 'parts_missing', 'customer_changed_mind', 'other'];

    protected $table = 'installation_jobs';

    protected $publicIdType = 'installation';

    protected $fillable = [
        'company_uuid',
        'order_uuid',
        'waypoint_uuid',
        'contractor_vendor_uuid',
        'job_type',
        'items',
        'scheduled_at',
        'status',
        'started_at',
        'finished_at',
        'failed_reason_code',
        'failed_note',
        'accepted_by_name',
        'accepted_signature_proof_uuid',
        'notes',
    ];

    protected $casts = [
        'items'        => Json::class,
        'scheduled_at' => 'datetime',
        'started_at'   => 'datetime',
        'finished_at'  => 'datetime',
    ];

    public function order(): BelongsTo
    {
        return $this->belongsTo(Order::class, 'order_uuid', 'uuid');
    }

    public function waypoint(): BelongsTo
    {
        return $this->belongsTo(Waypoint::class, 'waypoint_uuid', 'uuid');
    }

    public function contractor(): BelongsTo
    {
        return $this->belongsTo(Vendor::class, 'contractor_vendor_uuid', 'uuid');
    }

    public function crew(): HasMany
    {
        return $this->hasMany(InstallationCrew::class, 'installation_job_uuid', 'uuid')->orderBy('id');
    }

    public function signatureProof(): BelongsTo
    {
        return $this->belongsTo(Proof::class, 'accepted_signature_proof_uuid', 'uuid');
    }

    public function isClosed(): bool
    {
        return in_array($this->status, self::CLOSED, true);
    }

    /** The office may change the crew and the appointment until the work starts. */
    public function isEditable(): bool
    {
        return in_array($this->status, ['pending', 'arrived', 'delivered'], true);
    }
}
