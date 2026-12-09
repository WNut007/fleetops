<?php

namespace Fleetbase\FleetOps\Reporting\Templates\Concerns;

use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\ReportText;
use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\Query\Builder;

/**
 * Orders with what reports show about them: tracking number, customer, vehicle, driver, weight of the
 * payload (from its entities, in kg) and number of drop-off stops.
 *
 * Aliases: o orders, p payloads, tn tracking_numbers, v vehicles, d drivers, du the driver's user,
 * cc / cv the customer as contact / vendor, ew entity weight per payload, ws waypoint count per payload.
 */
trait OrderSource
{
    /** Order date: when it is scheduled for, otherwise when it was created. */
    protected const ORDER_DATE = 'COALESCE(o.scheduled_at, o.created_at)';

    protected const TRACKING = 'COALESCE(tn.tracking_number, o.public_id)';
    protected const CUSTOMER = 'COALESCE(cc.name, cv.name)';
    protected const DRIVER   = 'du.name';
    protected const PLATE    = 'COALESCE(v.plate_number, v.name)';
    protected const WEIGHT   = 'COALESCE(ew.kg, 0)';
    protected const DISTANCE = 'COALESCE(o.distance, 0)';

    /** Drop-off points: the waypoints of a multi-drop order, otherwise 1 when it has a drop-off. */
    protected const STOPS = 'CASE WHEN ws.stop_count > 0 THEN ws.stop_count WHEN p.dropoff_uuid IS NOT NULL THEN 1 ELSE 0 END';

    /** Entity weight converted to kg. */
    protected const ENTITY_KG = "CASE LOWER(COALESCE(e.weight_unit, 'kg'))
        WHEN 'g' THEN CAST(e.weight AS DECIMAL(16,3)) / 1000
        WHEN 'gram' THEN CAST(e.weight AS DECIMAL(16,3)) / 1000
        WHEN 'grams' THEN CAST(e.weight AS DECIMAL(16,3)) / 1000
        WHEN 'lb' THEN CAST(e.weight AS DECIMAL(16,3)) * 0.453592
        WHEN 'lbs' THEN CAST(e.weight AS DECIMAL(16,3)) * 0.453592
        WHEN 't' THEN CAST(e.weight AS DECIMAL(16,3)) * 1000
        WHEN 'ton' THEN CAST(e.weight AS DECIMAL(16,3)) * 1000
        WHEN 'tonne' THEN CAST(e.weight AS DECIMAL(16,3)) * 1000
        WHEN 'tonnes' THEN CAST(e.weight AS DECIMAL(16,3)) * 1000
        ELSE CAST(e.weight AS DECIMAL(16,3)) END";

    protected function orderQuery(ConnectionInterface $connection, ReportContext $context): Builder
    {
        $company = $context->companyUuid;

        $weights = $connection->table('entities as e')
            ->selectRaw('e.payload_uuid, SUM(' . static::ENTITY_KG . ') as kg')
            ->where('e.company_uuid', $company)
            ->whereNull('e.deleted_at')
            ->groupBy('e.payload_uuid');

        $stops = $connection->table('waypoints as w')
            ->selectRaw('w.payload_uuid, COUNT(*) as stop_count')
            ->where('w.company_uuid', $company)
            ->whereNull('w.deleted_at')
            ->groupBy('w.payload_uuid');

        return $connection->table('orders as o')
            ->leftJoin('payloads as p', 'p.uuid', '=', 'o.payload_uuid')
            ->leftJoin('tracking_numbers as tn', 'tn.uuid', '=', 'o.tracking_number_uuid')
            ->leftJoin('vehicles as v', 'v.uuid', '=', 'o.vehicle_assigned_uuid')
            ->leftJoin('drivers as d', 'd.uuid', '=', 'o.driver_assigned_uuid')
            ->leftJoin('users as du', 'du.uuid', '=', 'd.user_uuid')
            ->leftJoin('contacts as cc', 'cc.uuid', '=', 'o.customer_uuid')
            ->leftJoin('vendors as cv', 'cv.uuid', '=', 'o.customer_uuid')
            ->leftJoinSub($weights, 'ew', 'ew.payload_uuid', '=', 'o.payload_uuid')
            ->leftJoinSub($stops, 'ws', 'ws.payload_uuid', '=', 'o.payload_uuid')
            ->where('o.company_uuid', $company)
            ->whereNull('o.deleted_at');
    }

    /** Customers that have orders, for the customer filter. */
    protected function customerOptions(ConnectionInterface $connection, ReportContext $context): array
    {
        return $connection->table('orders as o')
            ->leftJoin('contacts as cc', 'cc.uuid', '=', 'o.customer_uuid')
            ->leftJoin('vendors as cv', 'cv.uuid', '=', 'o.customer_uuid')
            ->where('o.company_uuid', $context->companyUuid)
            ->whereNull('o.deleted_at')
            ->whereNotNull('o.customer_uuid')
            ->selectRaw('o.customer_uuid as value, MAX(' . static::CUSTOMER . ') as label')
            ->groupBy('o.customer_uuid')
            ->orderBy('label')
            ->limit(1000)
            ->get()
            ->filter(fn ($row) => $row->label !== null)
            ->map(fn ($row) => ['value' => $row->value, 'label' => $row->label])
            ->values()
            ->all();
    }

    protected function driverOptions(ConnectionInterface $connection, ReportContext $context): array
    {
        return $connection->table('drivers as d')
            ->join('users as du', 'du.uuid', '=', 'd.user_uuid')
            ->where('d.company_uuid', $context->companyUuid)
            ->whereNull('d.deleted_at')
            ->orderBy('du.name')
            ->limit(1000)
            ->get(['d.uuid as value', 'du.name as label'])
            ->map(fn ($row) => ['value' => $row->value, 'label' => (string) $row->label])
            ->all();
    }

    protected function vehicleTypeOptions(ConnectionInterface $connection, ReportContext $context): array
    {
        return $connection->table('vehicles')
            ->where('company_uuid', $context->companyUuid)
            ->whereNull('deleted_at')
            ->whereNotNull('type')
            ->distinct()
            ->orderBy('type')
            ->pluck('type')
            ->map(fn ($type) => [
                'value' => $type,
                'label' => ReportText::has('vehicle_type.' . strtolower($type), $context->locale) ? ReportText::get('vehicle_type.' . strtolower($type), [], $context->locale) : $type,
            ])
            ->all();
    }

    protected function vehicleOptions(ConnectionInterface $connection, ReportContext $context): array
    {
        return $connection->table('vehicles')
            ->where('company_uuid', $context->companyUuid)
            ->whereNull('deleted_at')
            ->orderByRaw('COALESCE(plate_number, name)')
            ->limit(1000)
            ->get(['uuid', 'plate_number', 'name'])
            ->map(fn ($row) => ['value' => $row->uuid, 'label' => (string) ($row->plate_number ?: $row->name)])
            ->all();
    }

    protected function fleetOptions(ConnectionInterface $connection, ReportContext $context): array
    {
        return $connection->table('fleets')
            ->where('company_uuid', $context->companyUuid)
            ->whereNull('deleted_at')
            ->orderBy('name')
            ->limit(1000)
            ->get(['uuid as value', 'name as label'])
            ->map(fn ($row) => ['value' => $row->value, 'label' => (string) $row->label])
            ->all();
    }

    protected function statusOptions(ConnectionInterface $connection, ReportContext $context): array
    {
        return $connection->table('orders')
            ->where('company_uuid', $context->companyUuid)
            ->whereNull('deleted_at')
            ->whereNotNull('status')
            ->distinct()
            ->orderBy('status')
            ->pluck('status')
            ->map(fn ($status) => ['value' => $status, 'label' => ReportText::status($status, $context->locale)])
            ->all();
    }

    /** Restrict to vehicles in one of the given fleets. */
    protected function whereInFleets(Builder $query, array $fleets, string $vehicleColumn = 'v.uuid'): void
    {
        $query->whereExists(function (Builder $sub) use ($fleets, $vehicleColumn) {
            $sub->selectRaw('1')
                ->from('fleet_vehicles as fv')
                ->whereColumn('fv.vehicle_uuid', $vehicleColumn)
                ->whereIn('fv.fleet_uuid', $fleets)
                ->whereNull('fv.deleted_at');
        });
    }
}
