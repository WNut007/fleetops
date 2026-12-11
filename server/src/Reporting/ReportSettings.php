<?php

namespace Fleetbase\FleetOps\Reporting;

use Fleetbase\Models\Setting;

/**
 * Per-company report settings, stored as a company setting (no schema change):
 *   max_range_years: the longest date range a report may run over (default 3).
 *
 * Personal filter presets ("บันทึกตัวกรอง") are stored as a per-user setting.
 */
class ReportSettings
{
    public const KEY               = 'fleet-ops.report-centre';
    public const DEFAULT_MAX_YEARS = 3;
    public const MIN_YEARS         = 1;
    public const MAX_YEARS         = 10;

    /** Rows (or seconds) over which an export runs in the background. */
    public const BACKGROUND_ROWS     = 20000;
    public const BACKGROUND_PDF_ROWS = 500;

    public const MAX_PRESETS = 50;

    public static function normalize(mixed $value): array
    {
        $value = is_array($value) ? $value : [];
        $years = (int) ($value['max_range_years'] ?? self::DEFAULT_MAX_YEARS);

        return ['max_range_years' => max(self::MIN_YEARS, min(self::MAX_YEARS, $years ?: self::DEFAULT_MAX_YEARS))];
    }

    public static function forCompany(?string $companyUuid): array
    {
        return static::normalize(Setting::lookupForCompany($companyUuid, self::KEY, []));
    }

    public static function save(string $companyUuid, array $input): array
    {
        $settings = static::normalize(array_merge(static::forCompany($companyUuid), $input));
        Setting::configure('company.' . $companyUuid . '.' . self::KEY, $settings);

        return $settings;
    }

    public static function maxYears(?string $companyUuid): int
    {
        return static::forCompany($companyUuid)['max_range_years'];
    }

    // ── Personal presets ─────────────────────────────────────────────────────

    public static function presetKey(string $userUuid): string
    {
        return 'user.' . $userUuid . '.fleet-ops.report-presets';
    }

    /** @return array<int, array{id: string, template: string, name: string, request: array}> */
    public static function presets(string $userUuid, string $companyUuid): array
    {
        $all = Setting::lookup(static::presetKey($userUuid), []);

        return array_values(array_filter(is_array($all) ? $all : [], fn ($preset) => ($preset['company_uuid'] ?? null) === $companyUuid));
    }

    public static function savePresets(string $userUuid, array $presets): void
    {
        Setting::configure(static::presetKey($userUuid), array_values($presets));
    }

    /**
     * A preset holds only what the filter bar sets: template, name, date preset or range, filters,
     * grouping, sort and visible columns, each cleaned.
     */
    public static function normalizePreset(array $input): array
    {
        $string = fn ($value, $max = 120) => mb_substr(trim((string) $value), 0, $max);
        $range  = is_array($input['range'] ?? null) ? $input['range'] : [];

        return [
            'template' => $string($input['template'] ?? '', 64),
            'name'     => $string($input['name'] ?? ''),
            'range'    => [
                'preset' => in_array($range['preset'] ?? null, ['today', 'yesterday', 'last_7_days', 'this_month', 'last_month', 'custom'], true) ? $range['preset'] : 'custom',
                'from'   => preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) ($range['from'] ?? '')) ? $range['from'] : null,
                'to'     => preg_match('/^\d{4}-\d{2}-\d{2}$/', (string) ($range['to'] ?? '')) ? $range['to'] : null,
            ],
            'request'  => ReportRequest::fromArray(is_array($input['request'] ?? null) ? $input['request'] : [])->toArray(),
        ];
    }
}
