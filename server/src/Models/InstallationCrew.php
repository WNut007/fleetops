<?php

namespace Fleetbase\FleetOps\Models;

use Fleetbase\Models\Model;
use Fleetbase\Traits\HasUuid;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * One person of an installation job's crew. Crew have no login: the office lists them and the
 * driver ticks who came.
 */
class InstallationCrew extends Model
{
    use HasUuid;

    public const ROLES = ['lead', 'technician', 'helper', 'driver'];

    protected $table = 'installation_crew';

    protected $fillable = ['installation_job_uuid', 'name', 'role', 'vendor_uuid', 'driver_uuid', 'present'];

    protected $casts = ['present' => 'boolean'];

    public function job(): BelongsTo
    {
        return $this->belongsTo(InstallationJob::class, 'installation_job_uuid', 'uuid');
    }

    public function vendor(): BelongsTo
    {
        return $this->belongsTo(Vendor::class, 'vendor_uuid', 'uuid');
    }

    public function driver(): BelongsTo
    {
        return $this->belongsTo(Driver::class, 'driver_uuid', 'uuid');
    }
}
