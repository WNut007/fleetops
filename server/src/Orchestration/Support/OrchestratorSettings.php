<?php

namespace Fleetbase\FleetOps\Orchestration\Support;

use Fleetbase\FleetOps\Support\Routing\RoutingProviderPolicy;
use Fleetbase\Models\Setting;

/**
 * OrchestratorSettings.
 *
 * Single reader for the organization's Orchestrator settings. The settings
 * page saves them as one company setting (`fleet-ops.allocation-settings`);
 * every runtime consumer (workbench runs, the public API, auto-allocation)
 * reads them through here so they all see what the organization selected.
 */
class OrchestratorSettings
{
    public const KEY = 'fleet-ops.allocation-settings';

    /**
     * System-level engine key read before the company setting existed.
     * Still honoured as the default for organizations that never saved.
     */
    public const LEGACY_ENGINE_KEY = 'fleetops.orchestrator_engine';

    public const DEFAULT_ENGINE = 'greedy';

    /**
     * Owner decisions of 13 Dec 2026 (fleetbase docs/routing-plan.md 9.1):
     * - driving: at most 4 h continuous, then a 30-minute rest; at most 8 h a day;
     * - a driver without any schedule works the default hours 08:00–18:00;
     * - one company depot (a place) is the start and end point of planned routes.
     *
     * `max_travel_time_seconds` (1 h) was stored by the settings page but never
     * read by any engine; it is no longer used. The daily limit is
     * `max_driving_seconds_per_day`.
     */
    public static function defaults(): array
    {
        return [
            'allocation_engine'              => static::DEFAULT_ENGINE,
            'auto_allocate_on_create'        => false,
            'auto_reallocate_on_complete'    => false,
            'balance_workload'               => false,
            'max_driving_seconds_per_day'    => 8 * 3600,
            'max_continuous_driving_seconds' => 4 * 3600,
            'driving_break_seconds'          => 30 * 60,
            'default_shift_start'            => '08:00',
            'default_shift_end'              => '18:00',
            'depot_place_uuid'               => null,
        ];
    }

    /**
     * The settings the page may save, cleaned. Unknown keys are dropped.
     */
    public static function sanitize(array $input): array
    {
        $defaults = static::defaults();
        $hhmm     = fn ($value, $fallback) => is_string($value) && preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $value) ? $value : $fallback;
        $seconds  = fn ($value, $fallback, $min, $max) => is_numeric($value) ? max($min, min($max, (int) $value)) : $fallback;

        return [
            'allocation_engine'              => (string) ($input['allocation_engine'] ?? static::DEFAULT_ENGINE),
            'auto_allocate_on_create'        => (bool) ($input['auto_allocate_on_create'] ?? false),
            'auto_reallocate_on_complete'    => (bool) ($input['auto_reallocate_on_complete'] ?? false),
            'balance_workload'               => (bool) ($input['balance_workload'] ?? false),
            'max_driving_seconds_per_day'    => $seconds($input['max_driving_seconds_per_day'] ?? null, $defaults['max_driving_seconds_per_day'], 3600, 24 * 3600),
            'max_continuous_driving_seconds' => $seconds($input['max_continuous_driving_seconds'] ?? null, $defaults['max_continuous_driving_seconds'], 1800, 24 * 3600),
            'driving_break_seconds'          => $seconds($input['driving_break_seconds'] ?? null, $defaults['driving_break_seconds'], 0, 4 * 3600),
            'default_shift_start'            => $hhmm($input['default_shift_start'] ?? null, $defaults['default_shift_start']),
            'default_shift_end'              => $hhmm($input['default_shift_end'] ?? null, $defaults['default_shift_end']),
            'depot_place_uuid'               => filled($input['depot_place_uuid'] ?? null) ? (string) $input['depot_place_uuid'] : null,
        ];
    }

    /**
     * Resolve the organization's settings merged over the defaults.
     */
    public static function forCompany(?string $companyUuid): array
    {
        $saved    = Setting::lookupForCompany($companyUuid, static::KEY, []);
        $saved    = array_filter(is_array($saved) ? $saved : [], fn ($value) => $value !== null && $value !== '');
        $defaults = static::defaults();

        if (!isset($saved['allocation_engine'])) {
            $defaults['allocation_engine'] = Setting::lookup(static::LEGACY_ENGINE_KEY) ?: static::DEFAULT_ENGINE;
        }

        return array_merge($defaults, $saved);
    }

    /**
     * Identifier of the orchestration engine the organization selected, or the
     * built-in engine when the administrator has switched that provider off.
     */
    public static function engineForCompany(?string $companyUuid): string
    {
        $engine = (string) static::forCompany($companyUuid)['allocation_engine'];

        return RoutingProviderPolicy::allows($engine, $companyUuid) ? $engine : static::DEFAULT_ENGINE;
    }
}
