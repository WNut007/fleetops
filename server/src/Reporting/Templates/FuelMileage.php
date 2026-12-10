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
 * T3 น้ำมันและระยะทาง — fuel fills per vehicle in the range (optionally per month): litres, cost,
 * distance from the odometer readings on the fills, km per litre and cost per km.
 *
 * Distance is the difference between the highest and lowest odometer reading on the vehicle's fills in
 * the period (odometers are in km); a vehicle with one reading has no distance yet.
 */
class FuelMileage extends ReportTemplate
{
    use OrderSource;

    protected const LITRES   = "CASE WHEN LOWER(COALESCE(fr.metric_unit, 'l')) IN ('gal', 'gallon', 'gallons') THEN CAST(fr.volume AS DECIMAL(14,3)) * 3.78541 ELSE CAST(fr.volume AS DECIMAL(14,3)) END";
    protected const ODOMETER = 'CAST(fr.odometer AS DECIMAL(14,1))';

    public function key(): string
    {
        return 'fuel-mileage';
    }

    public function group(): string
    {
        return 'fleet';
    }

    public function dateExpression(): string
    {
        return 'fr.created_at';
    }

    public function rowId(): string
    {
        return 'v.uuid';
    }

    public function aggregateBy(): ?array
    {
        return ['v.uuid'];
    }

    public function baseQuery(ConnectionInterface $connection, ReportContext $context): Builder
    {
        return $connection->table('fuel_reports as fr')
            ->join('vehicles as v', 'v.uuid', '=', 'fr.vehicle_uuid')
            ->where('fr.company_uuid', $context->companyUuid)
            ->whereNull('fr.deleted_at');
    }

    public function columns(ReportContext $context): array
    {
        $kmDriven = '(MAX(' . static::ODOMETER . ') - MIN(' . static::ODOMETER . '))';
        $litres   = 'SUM(' . static::LITRES . ')';
        $cost     = 'SUM(CAST(fr.amount AS DECIMAL(18,0)))';

        return [
            Column::make('plate', 'MAX(COALESCE(v.plate_number, v.name))'),
            Column::make('vehicle_size', 'MAX(' . VehicleSize::expression('v', $context->locale) . ')')->rankBy(VehicleSize::STANDARD),
            Column::make('fills', 'COUNT(fr.uuid)', Column::INTEGER),
            Column::make('litres', $litres, Column::DECIMAL)->decimals(1)->total('sum'),
            Column::make('fuel_cost', $cost, Column::MONEY),
            Column::make('distance', "COALESCE({$kmDriven}, 0) * 1000", Column::DISTANCE)->decimals(0),
            Column::make('km_per_litre', "NULLIF({$kmDriven}, 0) / NULLIF({$litres}, 0)", Column::DECIMAL)->ratioTotal('distance', 'litres', 0.001),
            // fuel cost is in satang and distance in km: baht per km = cost / 100 / km
            Column::make('cost_per_km', "{$cost} / 100.0 / NULLIF({$kmDriven}, 0)", Column::DECIMAL)->ratioTotal('fuel_cost', 'distance', 10.0),
        ];
    }

    public function filters(): array
    {
        return [
            Filter::make('vehicle')->options(fn ($c, $ctx) => $this->vehicleOptions($c, $ctx))->whereIn('v.uuid'),
            Filter::make('fleet')->options(fn ($c, $ctx) => $this->fleetOptions($c, $ctx))->using(fn (Builder $q, array $fleets) => $this->whereInFleets($q, $fleets)),
            Filter::make('vehicle_size')->options(fn ($c, $ctx) => VehicleSize::options($c, $ctx))->using(VehicleSize::filter()),
        ];
    }

    public function groupings(): array
    {
        return [Grouping::month(), Grouping::byColumn('vehicle', 'plate'), Grouping::byColumn('vehicle_size', 'vehicle_size')];
    }

    public function defaultSort(): array
    {
        return ['plate', 'asc'];
    }

    public function kpis(ReportContext $context): array
    {
        return [
            Kpi::make('vehicles', 'COUNT(*)', Column::INTEGER, 'unit.vehicles'),
            Kpi::make('litres', 'SUM(r.litres)', Column::DECIMAL, 'unit.litres', 0),
            Kpi::make('fuel_cost', 'SUM(r.fuel_cost)', Column::MONEY, 'unit.baht', 0),
            Kpi::make('km_per_litre', 'SUM(r.distance) / 1000.0 / NULLIF(SUM(r.litres), 0)', Column::DECIMAL, 'unit.km_per_litre', 2),
            Kpi::make('cost_per_km', 'SUM(r.fuel_cost) * 10.0 / NULLIF(SUM(r.distance), 0)', Column::DECIMAL, 'unit.baht_per_km', 2),
        ];
    }

    public function builderConfig(): ?array
    {
        return BuilderConfigs::table('fuel_reports', ['public_id', 'volume', 'metric_unit', 'odometer', 'amount', 'currency', 'created_at'], 'created_at');
    }
}
