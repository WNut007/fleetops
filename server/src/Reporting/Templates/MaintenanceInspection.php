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
 * T4 ซ่อมบำรุงและตรวจสภาพ — one row per vehicle: work orders opened and maintenance cost in the range,
 * inspections and failed inspections in the range, the last completed service, the next due service and
 * whether it is overdue (today, in the company's time zone).
 *
 * The rows are vehicles, so the date range is applied inside each activity subquery rather than to the
 * vehicle rows (appliesDateRange() is false).
 */
class MaintenanceInspection extends ReportTemplate
{
    use OrderSource;

    protected const OPEN_WORK_ORDER = "LOWER(COALESCE(wo.status, '')) NOT IN ('completed', 'closed', 'canceled', 'cancelled', 'done')";
    protected const FAILED          = "(LOWER(COALESCE(i.result, '')) IN ('fail', 'failed') OR COALESCE(i.failed_items, 0) > 0)";

    public function key(): string
    {
        return 'maintenance-inspection';
    }

    public function group(): string
    {
        return 'fleet';
    }

    public function dateExpression(): string
    {
        return 'v.created_at';
    }

    public function appliesDateRange(): bool
    {
        return false;
    }

    public function rowId(): string
    {
        return 'v.id';
    }

    public function baseQuery(ConnectionInterface $connection, ReportContext $context): Builder
    {
        $company = $context->companyUuid;
        $start   = $context->range->startUtc();
        $end     = $context->range->endUtc();

        $workOrders = $connection->table('work_orders as wo')
            ->selectRaw('wo.target_uuid as vehicle_uuid, COUNT(*) as total, SUM(CASE WHEN ' . static::OPEN_WORK_ORDER . ' THEN 1 ELSE 0 END) as open_total')
            ->where('wo.company_uuid', $company)
            ->whereNull('wo.deleted_at')
            ->where('wo.target_type', 'like', '%Vehicle')
            ->whereRaw('COALESCE(wo.opened_at, wo.created_at) >= ?', [$start])
            ->whereRaw('COALESCE(wo.opened_at, wo.created_at) < ?', [$end])
            ->groupBy('wo.target_uuid');

        $maintenance = $connection->table('maintenances as m')
            ->selectRaw('m.maintainable_uuid as vehicle_uuid, SUM(CAST(m.total_cost AS DECIMAL(18,0))) as cost')
            ->where('m.company_uuid', $company)
            ->whereNull('m.deleted_at')
            ->where('m.maintainable_type', 'like', '%Vehicle')
            ->whereRaw('COALESCE(m.completed_at, m.scheduled_at, m.created_at) >= ?', [$start])
            ->whereRaw('COALESCE(m.completed_at, m.scheduled_at, m.created_at) < ?', [$end])
            ->groupBy('m.maintainable_uuid');

        // Last completed service up to the end of the range (not only inside it).
        $lastService = $connection->table('maintenances as ml')
            ->selectRaw('ml.maintainable_uuid as vehicle_uuid, MAX(ml.completed_at) as last_at')
            ->where('ml.company_uuid', $company)
            ->whereNull('ml.deleted_at')
            ->where('ml.maintainable_type', 'like', '%Vehicle')
            ->whereNotNull('ml.completed_at')
            ->where('ml.completed_at', '<', $end)
            ->groupBy('ml.maintainable_uuid');

        $nextService = $connection->table('maintenance_schedules as ms')
            ->selectRaw('ms.subject_uuid as vehicle_uuid, MIN(ms.next_due_date) as next_due')
            ->where('ms.company_uuid', $company)
            ->whereNull('ms.deleted_at')
            ->where('ms.subject_type', 'like', '%Vehicle')
            ->whereNotNull('ms.next_due_date')
            ->whereRaw("LOWER(COALESCE(ms.status, 'active')) NOT IN ('paused', 'inactive', 'archived', 'canceled', 'cancelled')")
            ->groupBy('ms.subject_uuid');

        $inspections = $connection->table('inspection_submissions as i')
            ->selectRaw('i.vehicle_uuid, COUNT(*) as total, SUM(CASE WHEN ' . static::FAILED . ' THEN 1 ELSE 0 END) as failed')
            ->where('i.company_uuid', $company)
            ->whereNull('i.deleted_at')
            ->whereRaw('COALESCE(i.submitted_at, i.created_at) >= ?', [$start])
            ->whereRaw('COALESCE(i.submitted_at, i.created_at) < ?', [$end])
            ->groupBy('i.vehicle_uuid');

        return $connection->table('vehicles as v')
            ->leftJoinSub($workOrders, 'wo_s', 'wo_s.vehicle_uuid', '=', 'v.uuid')
            ->leftJoinSub($maintenance, 'm_s', 'm_s.vehicle_uuid', '=', 'v.uuid')
            ->leftJoinSub($lastService, 'ml_s', 'ml_s.vehicle_uuid', '=', 'v.uuid')
            ->leftJoinSub($nextService, 'ms_s', 'ms_s.vehicle_uuid', '=', 'v.uuid')
            ->leftJoinSub($inspections, 'i_s', 'i_s.vehicle_uuid', '=', 'v.uuid')
            ->where('v.company_uuid', $company)
            ->whereNull('v.deleted_at');
    }

    public function columns(ReportContext $context): array
    {
        $today = $context->now->setTimezone($context->timezone())->format('Y-m-d');

        return [
            Column::make('plate', static::PLATE),
            Column::make('vehicle_size', VehicleSize::expression('v', $context->locale))->rankBy(VehicleSize::STANDARD),
            Column::make('work_orders', 'COALESCE(wo_s.total, 0)', Column::INTEGER),
            Column::make('open_work_orders', 'COALESCE(wo_s.open_total, 0)', Column::INTEGER),
            Column::make('maintenance_cost', 'COALESCE(m_s.cost, 0)', Column::MONEY),
            Column::make('last_service', 'ml_s.last_at', Column::DATETIME),
            Column::make('next_service', 'SUBSTR(ms_s.next_due, 1, 10)', Column::DATE),
            Column::make('inspections', 'COALESCE(i_s.total, 0)', Column::INTEGER),
            Column::make('failed_inspections', 'COALESCE(i_s.failed, 0)', Column::INTEGER),
            // $today is generated by the server as Y-m-d, never user input.
            Column::make('overdue', "CASE WHEN ms_s.next_due IS NOT NULL AND SUBSTR(ms_s.next_due, 1, 10) < '{$today}' THEN 1 ELSE 0 END", Column::BOOLEAN)->total('none'),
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
        return [Grouping::byColumn('vehicle_size', 'vehicle_size')];
    }

    public function defaultSort(): array
    {
        return ['plate', 'asc'];
    }

    public function kpis(ReportContext $context): array
    {
        return [
            Kpi::make('vehicles', 'COUNT(*)', Column::INTEGER, 'unit.vehicles'),
            Kpi::make('work_orders', 'SUM(r.work_orders)', Column::INTEGER),
            Kpi::make('maintenance_cost', 'SUM(r.maintenance_cost)', Column::MONEY, 'unit.baht', 0),
            Kpi::make('failed_inspections', 'SUM(r.failed_inspections)', Column::INTEGER),
            Kpi::make('overdue', 'SUM(r.overdue)', Column::INTEGER, 'unit.vehicles'),
        ];
    }

    public function builderConfig(): ?array
    {
        return BuilderConfigs::table('maintenances', ['public_id', 'type', 'status', 'scheduled_at', 'completed_at', 'total_cost', 'currency'], 'created_at');
    }
}
