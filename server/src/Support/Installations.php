<?php

namespace Fleetbase\FleetOps\Support;

use Fleetbase\FleetOps\Flow\Activity;
use Fleetbase\FleetOps\Models\InstallationCrew;
use Fleetbase\FleetOps\Models\InstallationJob;
use Fleetbase\FleetOps\Models\Order;
use Fleetbase\FleetOps\Models\OrderConfig;
use Fleetbase\FleetOps\Models\Proof;
use Fleetbase\FleetOps\Models\TrackingStatus;
use Fleetbase\FleetOps\Models\Vendor;
use Fleetbase\FleetOps\Models\Waypoint;
use Fleetbase\FleetOps\Support\OrderConfig\OrderConfigTemplates;
use Fleetbase\FleetOps\Support\OrderConfig\Templates\InstallationTemplate;
use Fleetbase\Models\Company;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Installation jobs carried by the stops of an order: creating them with the order, finding the job
 * of a stop, following the flow's steps, and presenting them to the driver app and the console.
 */
class Installations
{
    public const CONTRACTOR_VENDOR_TYPE = 'installation_contractor';

    // ------------------------------------------------------------------ finding

    /**
     * Whether the order can have installation steps at all: read from its flow, so orders of every
     * other type never query installation jobs.
     */
    public static function appliesTo(?OrderConfig $config): bool
    {
        return $config !== null && InstallationRules::flowHasSteps(is_array($config->flow) ? $config->flow : []);
    }

    /** The installation job of a service stop (see ResolvesOrderServiceStops), or null. */
    public static function jobForStop(Order $order, ?array $stop): ?InstallationJob
    {
        if (!$stop) {
            return null;
        }

        $waypoint = $stop['waypoint'] ?? null;
        if ($waypoint instanceof Waypoint) {
            return InstallationJob::where('order_uuid', $order->uuid)->where('waypoint_uuid', $waypoint->uuid)->first();
        }

        return ($stop['type'] ?? null) === 'dropoff'
            ? InstallationJob::where('order_uuid', $order->uuid)->whereNull('waypoint_uuid')->first()
            : null;
    }

    public static function hasJobs(Order $order): bool
    {
        return InstallationJob::where('order_uuid', $order->uuid)->exists();
    }

    public static function resolveProof(mixed $proof): ?Proof
    {
        if ($proof instanceof Proof) {
            return $proof;
        }

        return is_string($proof) && $proof !== '' ? Proof::where('public_id', $proof)->orWhere('uuid', $proof)->first() : null;
    }

    /** The language of the person taking the step: the signed-in user's, else the server's. */
    public static function locale(): string
    {
        return MailText::localeFor((object) ['user_uuid' => session('user')]);
    }

    /** What a step sends for the installation. */
    public static function stepInput(Request $request): array
    {
        return $request->only(['reason_code', 'note', 'accepted_by_name']);
    }

    // ------------------------------------------------------------------ creating

    /**
     * The company's "ส่ง + ติดตั้ง" order config, made on first use.
     */
    public static function orderConfig(?Company $company = null): ?OrderConfig
    {
        $company ??= Company::where('uuid', session('company'))->first();

        return $company ? OrderConfigTemplates::create(InstallationTemplate::KEY, $company) : null;
    }

    /**
     * The installations sent with a new order, checked: [list, null] or [[], message key].
     * `stop` is the waypoint's position in payload.waypoints, or "dropoff".
     *
     * @return array{0: array, 1: ?string}
     */
    public static function normalizeInput(mixed $installations, string $companyUuid): array
    {
        $list = [];
        foreach (is_array($installations) ? $installations : [] as $raw) {
            $stop = $raw['stop'] ?? null;
            if ($stop !== 'dropoff' && !is_numeric($stop)) {
                return [[], 'stop'];
            }
            $stop = $stop === 'dropoff' ? $stop : (int) $stop;
            if (isset($list[$stop])) {
                return [[], 'duplicate'];
            }

            [$attributes, $error] = static::jobAttributes($raw, $companyUuid);
            if ($error) {
                return [[], $error];
            }

            $list[$stop] = [
                'stop'       => $stop,
                'attributes' => $attributes,
                'items'      => is_array($raw['items'] ?? null) ? $raw['items'] : [],
                'crew'       => static::crewInput($raw['crew'] ?? []),
            ];
        }

        return [array_values($list), null];
    }

    /**
     * The office's fields of a job: [attributes, null] or [[], message key].
     *
     * @return array{0: array, 1: ?string}
     */
    public static function jobAttributes(array $raw, string $companyUuid): array
    {
        $attributes = [];

        if (array_key_exists('job_type', $raw)) {
            if (!in_array($raw['job_type'], InstallationJob::TYPES, true)) {
                return [[], 'job_type'];
            }
            $attributes['job_type'] = $raw['job_type'];
        }

        if (array_key_exists('scheduled_at', $raw)) {
            try {
                $attributes['scheduled_at'] = filled($raw['scheduled_at']) ? Carbon::parse($raw['scheduled_at'])->utc() : null;
            } catch (\Throwable) {
                return [[], 'scheduled_at'];
            }
        }

        if (array_key_exists('contractor_vendor_uuid', $raw)) {
            $contractor = $raw['contractor_vendor_uuid'] ?: null;
            if ($contractor && !Vendor::where('company_uuid', $companyUuid)->where('uuid', $contractor)->exists()) {
                return [[], 'contractor'];
            }
            $attributes['contractor_vendor_uuid'] = $contractor;
        }

        if (array_key_exists('notes', $raw)) {
            $attributes['notes'] = InstallationRules::text($raw['notes']);
        }

        return [$attributes, null];
    }

    /** Why the office's installation input was refused, in the signed-in user's language. */
    public static function inputMessage(string $key): string
    {
        $messages = match (static::locale()) {
            'th' => [
                'stop'         => 'ไม่พบจุดส่งของงานติดตั้ง',
                'duplicate'    => 'หนึ่งจุดส่งมีงานติดตั้งได้ใบเดียว',
                'job_type'     => 'ประเภทงานติดตั้งไม่ถูกต้อง',
                'scheduled_at' => 'วันเวลานัดติดตั้งไม่ถูกต้อง',
                'contractor'   => 'ไม่พบผู้รับเหมาติดตั้งนี้',
                'locked'       => 'งานติดตั้งเริ่มแล้ว แก้ทีมหรือวันนัดไม่ได้',
            ],
            default => [
                'stop'         => 'The stop of the installation was not found.',
                'duplicate'    => 'A stop can have one installation job.',
                'job_type'     => 'The installation type is not valid.',
                'scheduled_at' => 'The installation appointment is not a valid date.',
                'contractor'   => 'The installation contractor was not found.',
                'locked'       => 'The installation has started: its crew and appointment can no longer be changed.',
            ],
        };

        return $messages[$key] ?? $key;
    }

    /** Crew rows with a name, a known role and the present flag. */
    public static function crewInput(mixed $crew): array
    {
        return collect(is_array($crew) ? $crew : [])
            ->filter(fn ($member) => is_array($member) && InstallationRules::text($member['name'] ?? null) !== null)
            ->map(fn ($member) => [
                'uuid'    => Str::isUuid($member['uuid'] ?? null) ? $member['uuid'] : null,
                'name'    => Str::limit(trim($member['name']), 191, ''),
                'role'    => in_array($member['role'] ?? null, InstallationCrew::ROLES, true) ? $member['role'] : 'technician',
                'present' => Utils::isTrue($member['present'] ?? false),
            ])
            ->values()
            ->all();
    }

    /**
     * Create the jobs of a new order, once its payload, waypoints and items exist.
     */
    public static function createForOrder(Order $order, array $installations): void
    {
        $payload   = $order->payload()->first();
        $waypoints = $payload ? $payload->waypointMarkers()->get()->keyBy('order') : collect();
        $entities  = $payload ? $payload->entities()->orderBy('id')->get()->values() : collect();

        foreach ($installations as $installation) {
            $waypoint = $installation['stop'] === 'dropoff' ? null : $waypoints->get($installation['stop']);
            if ($installation['stop'] !== 'dropoff' && !$waypoint) {
                continue;
            }

            $job = InstallationJob::create(array_merge($installation['attributes'], [
                'company_uuid'  => $order->company_uuid,
                'order_uuid'    => $order->uuid,
                'waypoint_uuid' => $waypoint?->uuid,
                'status'        => 'pending',
                'items'         => static::itemsFor($installation['items'], $entities),
            ]));

            static::syncCrew($job, $installation['crew'], true);
        }
    }

    /**
     * `{entity_index | entity_uuid, qty}` rows as stored: the item's uuid and how many to install.
     * Items that are not part of the order are left out.
     */
    protected static function itemsFor(array $items, Collection $entities): array
    {
        return collect($items)->map(function ($item) use ($entities) {
            $entity = isset($item['entity_uuid'])
                ? $entities->firstWhere('uuid', $item['entity_uuid'])
                : (is_numeric($item['entity_index'] ?? null) ? $entities->get((int) $item['entity_index']) : null);

            return $entity ? ['entity_uuid' => $entity->uuid, 'qty' => max(1, (int) ($item['qty'] ?? 1))] : null;
        })->filter()->values()->all();
    }

    /**
     * Save the crew. A row with the uuid of a member of this job updates it, any other adds one.
     * The office's list is the whole crew (`$replace`); the driver's only ticks and adds.
     */
    public static function syncCrew(InstallationJob $job, array $crew, bool $replace = false): void
    {
        DB::transaction(function () use ($job, $crew, $replace) {
            $existing = $job->crew()->get()->keyBy('uuid');
            $kept     = [];

            foreach ($crew as $member) {
                $values = ['name' => $member['name'], 'role' => $member['role'], 'present' => $member['present']];
                $row    = $member['uuid'] ? $existing->get($member['uuid']) : null;
                if ($row) {
                    $row->update($values);
                } else {
                    $row = InstallationCrew::create($values + ['installation_job_uuid' => $job->uuid, 'vendor_uuid' => $job->contractor_vendor_uuid]);
                }
                $kept[] = $row->uuid;
            }

            if ($replace) {
                $job->crew()->whereNotIn('uuid', $kept)->delete();
            }
        });

        $job->unsetRelation('crew');
    }

    // ------------------------------------------------------------------ steps

    /**
     * Move the job along with the step taken at its stop.
     */
    public static function recordStep(?InstallationJob $job, Activity $activity, array $input = [], ?Proof $proof = null): void
    {
        $status = (string) $activity->get('code');
        if (!$job || $status === 'pending' || !in_array($status, InstallationJob::STATUSES, true)) {
            return;
        }

        $values = ['status' => $status];
        if ($status === 'installing') {
            $values['started_at'] = $job->started_at ?? now();
        }
        if (in_array($status, InstallationJob::CLOSED, true)) {
            $values['finished_at'] = now();
        }
        if ($status === 'failed') {
            $values['failed_reason_code'] = $input['reason_code'] ?? null;
            $values['failed_note']        = InstallationRules::text($input['note'] ?? null);
        }
        if (in_array($status, ['accepted', 'accepted_with_notes'], true)) {
            $values['accepted_by_name'] = InstallationRules::text($input['accepted_by_name'] ?? null);
            if ($status === 'accepted_with_notes') {
                // kept with the office's own notes, not instead of them
                $values['notes'] = implode("\n", array_filter([$job->notes, InstallationRules::text($input['note'] ?? null)]));
            }
            if ($proof?->file?->type === 'signature') {
                $values['accepted_signature_proof_uuid'] = $proof->uuid;
            }
        }

        $job->update($values);
    }

    // ------------------------------------------------------------------ photos

    /** The photos taken for a job, oldest first. */
    public static function photos(InstallationJob $job): Collection
    {
        return Proof::where('order_uuid', $job->order_uuid)
            ->whereNotNull('file_uuid')
            ->with('file')
            ->orderBy('created_at')
            ->orderBy('id')
            ->get()
            ->filter(fn (Proof $proof) => data_get($proof->data, 'installation_job_uuid') === $job->uuid && in_array(data_get($proof->data, 'stage'), InstallationJob::STAGES, true))
            ->values();
    }

    /** How many photos each stage has. */
    public static function photoCounts(InstallationJob $job): array
    {
        $counts = static::photos($job)->countBy(fn (Proof $proof) => data_get($proof->data, 'stage'));

        return collect(InstallationJob::STAGES)->mapWithKeys(fn ($stage) => [$stage => (int) $counts->get($stage, 0)])->all();
    }

    // ------------------------------------------------------------------ presenting

    /**
     * The order's jobs for the driver app, each naming its stop by place id (as payload stops and
     * proofs do).
     */
    public static function forDriver(Order $order): array
    {
        return static::jobsOf($order)->map(fn (InstallationJob $job) => static::present($job, $order))->values()->all();
    }

    /** The same with what only the office sees: contractor ids, photos, signature and step times. */
    public static function forOffice(Order $order): array
    {
        return static::jobsOf($order)->map(function (InstallationJob $job) use ($order) {
            $signature = $job->signatureProof;

            return array_merge(static::present($job, $order), [
                'uuid'                   => $job->uuid,
                'contractor_vendor_uuid' => $job->contractor_vendor_uuid,
                'editable'               => $job->isEditable(),
                'signature_url'          => $signature?->file_url,
                'timeline'               => static::timeline($job, $order),
                'photos'                 => static::photos($job)->map(fn (Proof $proof) => [
                    'id'         => $proof->public_id,
                    'stage'      => data_get($proof->data, 'stage'),
                    'url'        => $proof->file_url,
                    'taken_at'   => data_get($proof->data, 'taken_at') ?? $proof->created_at?->toIso8601String(),
                    'latitude'   => data_get($proof->data, 'latitude'),
                    'longitude'  => data_get($proof->data, 'longitude'),
                ])->all(),
            ]);
        })->values()->all();
    }

    protected static function jobsOf(Order $order): Collection
    {
        return InstallationJob::where('order_uuid', $order->uuid)->with(['crew', 'contractor', 'waypoint.place', 'signatureProof.file'])->orderBy('id')->get()
            ->sortBy(fn (InstallationJob $job) => $job->waypoint?->order ?? PHP_INT_MAX);
    }

    protected static function present(InstallationJob $job, Order $order): array
    {
        $place    = $job->waypoint_uuid ? $job->waypoint?->place : $order->payload?->dropoff;
        $entities = $order->payload?->entities ?? collect();

        return [
            'id'                 => $job->public_id,
            'stop'               => $place?->public_id,
            'stop_name'          => $place?->name ?: $place?->street1,
            'status'             => $job->status,
            'job_type'           => $job->job_type,
            'scheduled_at'       => $job->scheduled_at?->toIso8601String(),
            'started_at'         => $job->started_at?->toIso8601String(),
            'finished_at'        => $job->finished_at?->toIso8601String(),
            'contractor_name'    => $job->contractor?->name,
            'items'              => collect($job->items ?? [])->map(fn ($item) => [
                'id'   => $entities->firstWhere('uuid', $item['entity_uuid'] ?? null)?->public_id,
                'name' => $entities->firstWhere('uuid', $item['entity_uuid'] ?? null)?->name,
                'qty'  => (int) ($item['qty'] ?? 1),
            ])->all(),
            'crew'               => $job->crew->map(fn (InstallationCrew $member) => [
                'uuid'    => $member->uuid,
                'name'    => $member->name,
                'role'    => $member->role,
                'present' => (bool) $member->present,
            ])->values()->all(),
            'photo_counts'       => static::photoCounts($job),
            'failed_reason_code' => $job->failed_reason_code,
            'failed_note'        => $job->failed_note,
            'accepted_by_name'   => $job->accepted_by_name,
            'notes'              => $job->notes,
        ];
    }

    /** When each job step was taken, from the stop's own tracking statuses. */
    protected static function timeline(InstallationJob $job, Order $order): array
    {
        $trackingNumber = $job->waypoint_uuid ? $job->waypoint?->tracking_number_uuid : $order->payload?->dropoff_tracking_number_uuid;
        if (!$trackingNumber) {
            return [];
        }

        return TrackingStatus::where('tracking_number_uuid', $trackingNumber)->orderBy('created_at')->orderBy('id')->get()
            ->map(fn (TrackingStatus $status) => ['code' => strtolower((string) $status->code), 'at' => $status->created_at?->toIso8601String()])
            ->filter(fn (array $entry) => in_array($entry['code'], InstallationJob::STATUSES, true))
            ->values()
            ->all();
    }
}
