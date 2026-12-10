<?php

namespace Fleetbase\FleetOps\Reporting\Templates;

use Fleetbase\FleetOps\Reporting\Definition\Column;
use Fleetbase\FleetOps\Reporting\Definition\Filter;
use Fleetbase\FleetOps\Reporting\Definition\Grouping;
use Fleetbase\FleetOps\Reporting\Definition\Kpi;
use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\Support\VehicleSize;
use Fleetbase\FleetOps\Reporting\Templates\Concerns\OrderSource;
use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\Query\Builder;

/**
 * T1 สรุปการจัดส่งประจำวัน — one row per order (trip) on the day it is scheduled for (or created),
 * grouped by date with subtotals.
 */
class DailyShipmentSummary extends ReportTemplate
{
    use OrderSource;

    public function key(): string
    {
        return 'daily-shipment';
    }

    public function group(): string
    {
        return 'operations';
    }

    public function dateExpression(): string
    {
        return static::ORDER_DATE;
    }

    public function rowId(): string
    {
        return 'o.id';
    }

    public function baseQuery(ConnectionInterface $connection, ReportContext $context): Builder
    {
        return $this->orderQuery($connection, $context);
    }

    public function columns(ReportContext $context): array
    {
        return [
            Column::make('date', $context->localDate(static::ORDER_DATE), Column::DATE),
            Column::make('tracking_number', static::TRACKING),
            Column::make('customer', static::CUSTOMER),
            Column::make('plate', static::PLATE),
            Column::make('vehicle_size', VehicleSize::expression('v', $context->locale))->rankBy(VehicleSize::STANDARD),
            Column::make('driver', static::DRIVER),
            Column::make('stops', static::STOPS, Column::INTEGER),
            Column::make('weight', static::WEIGHT, Column::WEIGHT),
            Column::make('distance', static::DISTANCE, Column::DISTANCE),
            Column::make('status', 'o.status', Column::STATUS),
        ];
    }

    public function filters(): array
    {
        return [
            Filter::make('customer')->options(fn ($c, $ctx) => $this->customerOptions($c, $ctx))->whereIn('o.customer_uuid'),
            Filter::make('vehicle_size')->options(fn ($c, $ctx) => VehicleSize::options($c, $ctx))->using(VehicleSize::filter()),
            Filter::make('status')->options(fn ($c, $ctx) => $this->statusOptions($c, $ctx))->whereIn('o.status'),
            Filter::make('driver')->options(fn ($c, $ctx) => $this->driverOptions($c, $ctx))->whereIn('o.driver_assigned_uuid'),
        ];
    }

    public function groupings(): array
    {
        return [
            Grouping::date(),
            Grouping::byColumn('customer', 'customer'),
            Grouping::byColumn('vehicle', 'plate'),
            Grouping::byColumn('vehicle_size', 'vehicle_size'),
            Grouping::byColumn('driver', 'driver'),
        ];
    }

    public function defaultGrouping(): ?string
    {
        return Grouping::DATE;
    }

    public function defaultSort(): array
    {
        return ['tracking_number', 'asc'];
    }

    public function kpis(ReportContext $context): array
    {
        return [
            Kpi::make('trips', 'COUNT(*)', Column::INTEGER, 'unit.trips'),
            Kpi::make('stops', 'SUM(r.stops)', Column::INTEGER, 'unit.stops'),
            Kpi::make('weight', 'SUM(r.weight) / 1000.0', Column::DECIMAL, 'unit.tonnes', 1),
            Kpi::make('distance', 'SUM(r.distance)', Column::DISTANCE, 'unit.km', 0),
            Kpi::make('completed_rate', "SUM(CASE WHEN r.status = 'completed' THEN 1 ELSE 0 END) * 100.0 / NULLIF(COUNT(*), 0)", Column::PERCENT, 'unit.percent', 1),
        ];
    }

    public function builderConfig(): ?array
    {
        return BuilderConfigs::orders(['public_id', 'status', 'scheduled_at', 'distance', 'created_at'], 'scheduled_at');
    }
}
