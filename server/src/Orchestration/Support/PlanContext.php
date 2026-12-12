<?php

namespace Fleetbase\FleetOps\Orchestration\Support;

use Carbon\CarbonImmutable;
use Fleetbase\FleetOps\Models\Place;
use Fleetbase\Models\Company;
use Illuminate\Support\Collection;

/**
 * One planning day of one company: the local plan date, the company's driving rules, working
 * hours and depot (fleetbase docs/routing-plan.md gap 2, gap 3, decisions 2, 4 and 5).
 *
 * - The plan date is a day in the company's time zone. Shifts that overlap that local day are used,
 *   including overnight shifts. (Before, "today" was the UTC day: a 06:00 Thai shift fell on the day before.)
 * - Working hours of a vehicle: driver's fixed hours → driver's shift that day → vehicle's fixed hours →
 *   the default hours (08:00–18:00) when the driver has no schedule at all or there is no driver.
 *   A driver with a schedule but no shift that day is not available.
 * - For today, nobody starts before now.
 * - Driving: at most `max_driving_seconds_per_day` (VROOM max_travel_time), at most
 *   `max_continuous_driving_seconds` before a `driving_break_seconds` rest.
 * - Start and end: the company depot for plans of another day, or when a vehicle has no position;
 *   for today a vehicle starts where it is. Vehicles with return_to_depot end at the depot.
 */
class PlanContext
{
    /** Width of the window in which a rest may be taken; the rest is due at the latest when continuous driving could reach the limit. */
    public const BREAK_WINDOW_SECONDS = 3600;

    public function __construct(
        public readonly string $timezone,
        public readonly CarbonImmutable $day,
        public readonly array $settings,
        public readonly ?array $depot = null,
        public readonly ?CarbonImmutable $now = null,
    ) {
    }

    // ── Construction ──────────────────────────────────────────────────────────

    public static function forCompany(?string $companyUuid, ?string $planDate = null, ?Collection $orders = null): self
    {
        $timezone = static::companyTimezone($companyUuid);
        try {
            $settings = OrchestratorSettings::forCompany($companyUuid);
        } catch (\Throwable) {
            $settings = OrchestratorSettings::defaults(); // no settings table (unit tests): the decided defaults
        }
        $date     = static::validDate($planDate) ?? static::planDateFor($orders ?? collect(), $timezone);

        return new self(
            $timezone,
            CarbonImmutable::parse($date, $timezone)->startOfDay(),
            $settings,
            static::depotPoint($companyUuid, $settings['depot_place_uuid'] ?? null),
            CarbonImmutable::now($timezone)
        );
    }

    public static function companyTimezone(?string $companyUuid): string
    {
        try {
            $timezone = $companyUuid ? Company::where('uuid', $companyUuid)->value('timezone') : null;
        } catch (\Throwable) {
            $timezone = null; // no database (unit tests) or no companies table
        }

        return static::validTimezone($timezone) ?? 'Asia/Bangkok';
    }

    public static function validTimezone($timezone): ?string
    {
        return is_string($timezone) && in_array($timezone, \DateTimeZone::listIdentifiers(), true) ? $timezone : null;
    }

    public static function validDate($date): ?string
    {
        return is_string($date) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $date) && strtotime($date) !== false ? $date : null;
    }

    /** Local date of an order: its window start, else its scheduled time, else null. */
    public static function orderDate($order, string $timezone): ?string
    {
        $at = data_get($order, 'time_window_start') ?: data_get($order, 'scheduled_at');
        if (!$at) {
            return null;
        }

        return CarbonImmutable::parse($at instanceof \DateTimeInterface ? $at : (string) $at, 'UTC')->setTimezone($timezone)->toDateString();
    }

    /** The most common local date of the orders; today when none has a date. */
    public static function planDateFor(Collection $orders, string $timezone): string
    {
        $counts = $orders->map(fn ($order) => static::orderDate($order, $timezone))->filter()->countBy();
        if ($counts->isEmpty()) {
            return CarbonImmutable::now($timezone)->toDateString();
        }

        return (string) $counts->sortDesc()->keys()->first();
    }

    /**
     * Orders grouped by local date (orders without a date join the most common date).
     *
     * @return array<string, Collection>
     */
    public static function groupOrdersByDay(Collection $orders, string $timezone): array
    {
        $fallback = static::planDateFor($orders, $timezone);
        $groups   = $orders->groupBy(fn ($order) => static::orderDate($order, $timezone) ?? $fallback)->sortKeys();

        return $groups->map(fn ($group) => $group->values())->all();
    }

    protected static function depotPoint(?string $companyUuid, ?string $placeUuid): ?array
    {
        if (!$companyUuid || !$placeUuid) {
            return null;
        }
        try {
            $place = Place::where('uuid', $placeUuid)->where('company_uuid', $companyUuid)->first();
        } catch (\Throwable) {
            return null;
        }

        return static::point($place?->location);
    }

    public static function point($location): ?array
    {
        if (!$location || !method_exists($location, 'getLng')) {
            return null;
        }
        $lng = $location->getLng();
        $lat = $location->getLat();

        return is_numeric($lng) && is_numeric($lat) && !((float) $lng === 0.0 && (float) $lat === 0.0) ? [(float) $lng, (float) $lat] : null;
    }

    // ── Plan day ──────────────────────────────────────────────────────────────

    public function date(): string
    {
        return $this->day->toDateString();
    }

    public function isToday(): bool
    {
        return $this->now !== null && $this->now->toDateString() === $this->date();
    }

    /** A time of day ("HH:MM", "HH:MM:SS" or a date object) on the plan day, in the company's time zone. */
    public function at($timeOfDay): ?CarbonImmutable
    {
        if ($timeOfDay instanceof \DateTimeInterface) {
            $timeOfDay = $timeOfDay->format('H:i:s');
        }
        if (!is_string($timeOfDay) || !preg_match('/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/', trim($timeOfDay), $m)) {
            return null;
        }

        return $this->day->setTime((int) $m[1], (int) $m[2], (int) ($m[3] ?? 0));
    }

    /** [start, end] unix timestamps for two times of day; an end before the start is the next morning. */
    public function windowFromTimes($start, $end): ?array
    {
        $from = $this->at($start);
        $to   = $this->at($end);
        if (!$from || !$to) {
            return null;
        }
        if ($to->lessThanOrEqualTo($from)) {
            $to = $to->addDay();
        }

        return [$from->getTimestamp(), $to->getTimestamp()];
    }

    public function defaultWindow(): array
    {
        return $this->windowFromTimes($this->settings['default_shift_start'] ?? '08:00', $this->settings['default_shift_end'] ?? '18:00')
            ?? $this->windowFromTimes('08:00', '18:00');
    }

    // ── Vehicles ──────────────────────────────────────────────────────────────

    /**
     * Working hours of a vehicle on the plan day.
     *
     * @return array{window: ?array, source: string, reason: ?string}
     */
    public function vehicleWindow($vehicle, $driver = null): array
    {
        $window = null;
        $source = 'default';

        if ($driver && filled(data_get($driver, 'time_window_start')) && filled(data_get($driver, 'time_window_end'))) {
            $window = $this->windowFromTimes(data_get($driver, 'time_window_start'), data_get($driver, 'time_window_end'));
            $source = 'driver_hours';
        }

        if (!$window && $driver && $this->hasSchedule($driver)) {
            $shift = $this->shiftFor($driver);
            if (!$shift) {
                return ['window' => null, 'source' => 'schedule', 'reason' => 'no_shift'];
            }
            $window = [$this->timestamp($shift->start_at), $this->timestamp($shift->end_at)];
            $source = 'shift';
        }

        if (!$window && filled(data_get($vehicle, 'time_window_start')) && filled(data_get($vehicle, 'time_window_end'))) {
            $window = $this->windowFromTimes(data_get($vehicle, 'time_window_start'), data_get($vehicle, 'time_window_end'));
            $source = $window ? 'vehicle_hours' : $source;
        }

        $window ??= $this->defaultWindow();

        if ($this->isToday()) {
            $window[0] = max($window[0], $this->now->getTimestamp());
        }
        if ($window[1] <= $window[0]) {
            return ['window' => null, 'source' => $source, 'reason' => 'no_time_left'];
        }

        return ['window' => $window, 'source' => $source, 'reason' => null];
    }

    public function hasSchedule($driver): bool
    {
        $items = $driver->relationLoaded('scheduleItems') ? $driver->scheduleItems : $driver->scheduleItems()->limit(1)->get();

        return $items && $items->isNotEmpty();
    }

    /** The driver's first live shift that overlaps the local plan day (overnight shifts included). */
    public function shiftFor($driver)
    {
        $dayStart = $this->day->utc();
        $dayEnd   = $this->day->addDay()->utc();
        $statuses = \Fleetbase\FleetOps\Models\Driver::LIVE_SHIFT_STATUSES;

        $items = $driver->relationLoaded('scheduleItems')
            ? $driver->scheduleItems
            : $driver->scheduleItems()->where('start_at', '<', $dayEnd)->where('end_at', '>', $dayStart)->get();

        return $items
            ->filter(fn ($item) => in_array($item->status ?? 'scheduled', $statuses, true))
            ->filter(fn ($item) => $item->start_at && $item->end_at
                && $this->timestamp($item->start_at) < $dayEnd->getTimestamp()
                && $this->timestamp($item->end_at) > $dayStart->getTimestamp())
            ->sortBy(fn ($item) => $this->timestamp($item->start_at))
            ->first();
    }

    protected function timestamp($value): int
    {
        return $value instanceof \DateTimeInterface ? $value->getTimestamp() : CarbonImmutable::parse((string) $value, 'UTC')->getTimestamp();
    }

    /** Daily driving limit for a vehicle: the driver's own lower limit, if any, else the company limit. */
    public function maxDriving($vehicle, $driver = null): int
    {
        $company = (int) ($this->settings['max_driving_seconds_per_day'] ?? 8 * 3600);
        $own     = data_get($driver, 'max_travel_time') ?: data_get($vehicle, 'meta.max_travel_time_seconds');

        return is_numeric($own) && (int) $own > 0 ? min((int) $own, $company) : $company;
    }

    public function maxContinuousDriving(): int
    {
        return (int) ($this->settings['max_continuous_driving_seconds'] ?? 4 * 3600);
    }

    public function breakSeconds(): int
    {
        return (int) ($this->settings['driving_break_seconds'] ?? 1800);
    }

    /** Start point: the vehicle's position today, the depot for other days (or when the position is unknown). */
    public function startFor($vehicle, $driver = null): ?array
    {
        $current = static::point(data_get($driver, 'location')) ?? static::point(data_get($vehicle, 'location'));
        if ($this->depot && (!$this->isToday() || !$current)) {
            return $this->depot;
        }

        return $current ?? $this->depot;
    }

    public function endFor($vehicle, ?array $start): ?array
    {
        if (!data_get($vehicle, 'return_to_depot', true)) {
            return null;
        }

        return $this->depot ?? $start;
    }

    // ── Rests ─────────────────────────────────────────────────────────────────

    /**
     * A VROOM break that must start in the hour before continuous driving could reach the limit, counted
     * from $from (the route start or the end of the previous rest). Elapsed time is never less than driving
     * time, so a rest taken in this window always comes before the limit.
     */
    public function breakAfter(int $id, int $from, array $window): ?array
    {
        $latest   = $from + $this->maxContinuousDriving() - $this->breakSeconds();
        $earliest = max($from + 1800, $latest - static::BREAK_WINDOW_SECONDS);
        if ($this->breakSeconds() <= 0 || $latest + $this->breakSeconds() >= $window[1]) {
            return null; // the working day ends before a rest is due
        }

        return ['id' => $id, 'service' => $this->breakSeconds(), 'time_windows' => [[$earliest, $latest]], 'description' => 'driving_rest'];
    }

    /**
     * Driving stretches of a solved VROOM route: travel time between the start, each rest and the end.
     *
     * @return array{stretches: int[], longest: int, total: int, rests: int[]}
     */
    public static function drivingStretches(array $route): array
    {
        $stretches = [];
        $rests     = [];
        $last      = 0;
        $total     = 0;
        foreach ($route['steps'] ?? [] as $step) {
            $travelled = (int) ($step['duration'] ?? 0);
            $total     = max($total, $travelled);
            if (($step['type'] ?? null) === 'break') {
                $stretches[] = $travelled - $last;
                $rests[]     = (int) ($step['arrival'] ?? 0) + (int) ($step['service'] ?? 0);
                $last        = $travelled;
            }
        }
        $stretches[] = $total - $last;

        return ['stretches' => $stretches, 'longest' => max($stretches), 'total' => $total, 'rests' => $rests];
    }
}
