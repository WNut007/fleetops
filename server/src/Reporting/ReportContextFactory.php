<?php

namespace Fleetbase\FleetOps\Reporting;

use Fleetbase\FleetOps\Reporting\Support\DateRange;
use Fleetbase\Models\Company;

/**
 * Builds the run context from the company (name, time zone, maximum range) and the requested dates;
 * shared by the controller and the background export job.
 */
class ReportContextFactory
{
    public const DEFAULT_TIMEZONE = 'Asia/Bangkok';

    public static function make(string $companyUuid, mixed $from, mixed $to, ?string $locale = null): ReportContext
    {
        $locale  = ReportText::locale($locale);
        $company = Company::where('uuid', $companyUuid)->first(['uuid', 'name', 'timezone']);
        $tz      = static::timezone(data_get($company, 'timezone'));
        $range   = DateRange::fromInput($from, $to, $tz, ReportSettings::maxYears($companyUuid), $locale);

        return new ReportContext($companyUuid, $range, $locale, null, data_get($company, 'name'));
    }

    public static function timezone(mixed $timezone): string
    {
        return is_string($timezone) && in_array($timezone, \DateTimeZone::listIdentifiers(), true) ? $timezone : self::DEFAULT_TIMEZONE;
    }
}
