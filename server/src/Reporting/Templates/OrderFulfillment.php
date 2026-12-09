<?php

namespace Fleetbase\FleetOps\Reporting\Templates;

use Fleetbase\FleetOps\Reporting\Definition\Column;
use Fleetbase\FleetOps\Reporting\Definition\Filter;
use Fleetbase\FleetOps\Reporting\Definition\Grouping;
use Fleetbase\FleetOps\Reporting\Definition\Kpi;
use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\Templates\Concerns\OrderSource;
use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\Query\Builder;

/**
 * T2 ออเดอร์สำเร็จ / รอจัดรถ — orders created in the range: who they are assigned to, or "รอจัดรถ"
 * when neither a driver nor a vehicle is assigned yet, and how many hours open orders have been waiting.
 */
class OrderFulfillment extends ReportTemplate
{
    use OrderSource;

    protected const CLOSED  = "o.status IN ('completed', 'canceled', 'cancelled')";
    protected const PENDING = "o.status NOT IN ('completed', 'canceled', 'cancelled') AND o.vehicle_assigned_uuid IS NULL AND o.driver_assigned_uuid IS NULL";

    public function key(): string
    {
        return 'order-fulfillment';
    }

    public function group(): string
    {
        return 'operations';
    }

    public function dateExpression(): string
    {
        return 'o.created_at';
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
        $assignment = 'CASE WHEN o.driver_assigned_uuid IS NULL AND o.vehicle_assigned_uuid IS NULL THEN NULL ELSE '
            . $context->sql->concat("COALESCE(du.name, '—')", "' / '", "COALESCE(v.plate_number, v.name, '—')") . ' END';

        return [
            Column::make('tracking_number', static::TRACKING),
            Column::make('customer', static::CUSTOMER),
            Column::make('created_at', 'o.created_at', Column::DATETIME),
            Column::make('scheduled_at', 'o.scheduled_at', Column::DATETIME),
            Column::make('status', 'o.status', Column::STATUS),
            Column::make('assignment', $assignment)->whenEmpty('waiting_assignment'),
            Column::make('age_hours', 'CASE WHEN ' . static::CLOSED . ' THEN NULL ELSE ' . $context->hoursSince('o.created_at') . ' END', Column::HOURS)->total('none'),
            Column::make('is_completed', "CASE WHEN o.status = 'completed' THEN 1 ELSE 0 END", Column::INTEGER)->hidden(),
            Column::make('is_pending', 'CASE WHEN ' . static::PENDING . ' THEN 1 ELSE 0 END', Column::INTEGER)->hidden(),
        ];
    }

    public function filters(): array
    {
        return [
            Filter::make('state')
                ->options(fn ($c, $ctx) => array_map(fn ($state) => ['value' => $state, 'label' => \Fleetbase\FleetOps\Reporting\ReportText::get('state.' . $state, [], $ctx->locale)], ['completed', 'pending', 'in_progress']))
                ->using(function (Builder $query, array $states) {
                    $query->where(function (Builder $q) use ($states) {
                        foreach ($states as $state) {
                            match ($state) {
                                'completed'   => $q->orWhere('o.status', 'completed'),
                                'pending'     => $q->orWhereRaw('(' . static::PENDING . ')'),
                                'in_progress' => $q->orWhereRaw('(NOT ' . static::CLOSED . ' AND (o.vehicle_assigned_uuid IS NOT NULL OR o.driver_assigned_uuid IS NOT NULL))'),
                                default       => null,
                            };
                        }
                    });
                }),
            Filter::make('customer')->options(fn ($c, $ctx) => $this->customerOptions($c, $ctx))->whereIn('o.customer_uuid'),
            Filter::make('status')->options(fn ($c, $ctx) => $this->statusOptions($c, $ctx))->whereIn('o.status'),
        ];
    }

    public function groupings(): array
    {
        return [Grouping::date(), Grouping::byColumn('customer', 'customer')];
    }

    public function defaultSort(): array
    {
        return ['created_at', 'desc'];
    }

    public function kpis(ReportContext $context): array
    {
        return [
            Kpi::make('orders', 'COUNT(*)', Column::INTEGER, 'unit.orders'),
            Kpi::make('completed', 'SUM(r.is_completed)', Column::INTEGER, 'unit.orders'),
            Kpi::make('pending', 'SUM(r.is_pending)', Column::INTEGER, 'unit.orders'),
            Kpi::make('oldest_pending', 'MAX(CASE WHEN r.is_pending = 1 THEN r.age_hours END)', Column::HOURS),
        ];
    }

    public function builderConfig(): ?array
    {
        return BuilderConfigs::orders(['public_id', 'status', 'created_at', 'scheduled_at'], 'created_at');
    }
}
