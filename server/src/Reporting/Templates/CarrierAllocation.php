<?php

namespace Fleetbase\FleetOps\Reporting\Templates;

use Fleetbase\FleetOps\Reporting\Definition\Column;
use Fleetbase\FleetOps\Reporting\Definition\Filter;
use Fleetbase\FleetOps\Reporting\Definition\Grouping;
use Fleetbase\FleetOps\Reporting\Definition\Kpi;
use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\ReportText;
use Fleetbase\FleetOps\Reporting\Support\ThaiSort;
use Fleetbase\FleetOps\Reporting\Templates\Concerns\OrderSource;
use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\Query\Builder;

/**
 * T5 สัดส่วนงานผู้รับเหมา — orders per carrier: count, share of all orders in the range, weight, distance.
 *
 * The carrier is the order's facilitator when that is a vendor, otherwise the vendor that owns the
 * assigned vehicle or driver; orders with none of these are the company's own fleet (รถของบริษัท).
 */
class CarrierAllocation extends ReportTemplate
{
    use OrderSource;

    public const OWN_FLEET = '__own';

    protected const CARRIER = "COALESCE(CASE WHEN o.facilitator_type LIKE '%Vendor%' THEN o.facilitator_uuid END, v.vendor_uuid, d.vendor_uuid)";

    public function key(): string
    {
        return 'carrier-allocation';
    }

    public function group(): string
    {
        return 'carriers';
    }

    public function dateExpression(): string
    {
        return static::ORDER_DATE;
    }

    public function rowId(): string
    {
        return static::CARRIER;
    }

    public function aggregateBy(): ?array
    {
        return [static::CARRIER];
    }

    public function baseQuery(ConnectionInterface $connection, ReportContext $context): Builder
    {
        return $this->orderQuery($connection, $context)
            ->leftJoin('vendors as cr', fn ($join) => $join->on('cr.uuid', '=', $connection->raw(static::CARRIER)));
    }

    public function columns(ReportContext $context): array
    {
        return [
            Column::make('carrier', 'MAX(cr.name)')->whenEmpty('carrier.own_fleet'),
            Column::make('orders', 'COUNT(*)', Column::INTEGER),
            Column::make('share', 'COUNT(*) * 100.0 / SUM(COUNT(*)) OVER ()', Column::PERCENT)->total('sum'),
            Column::make('weight', 'SUM(' . static::WEIGHT . ')', Column::WEIGHT),
            Column::make('distance', 'SUM(' . static::DISTANCE . ')', Column::DISTANCE),
        ];
    }

    public function filters(): array
    {
        return [
            Filter::make('carrier')
                ->options(fn ($c, $ctx) => $this->carrierOptions($c, $ctx))
                ->using(function (Builder $query, array $carriers) {
                    $vendors = array_values(array_filter($carriers, fn ($c) => $c !== static::OWN_FLEET));
                    $query->where(function (Builder $q) use ($vendors, $carriers) {
                        if ($vendors !== []) {
                            $q->orWhereIn($q->getConnection()->raw(static::CARRIER), $vendors);
                        }
                        if (in_array(static::OWN_FLEET, $carriers, true)) {
                            $q->orWhereRaw(static::CARRIER . ' IS NULL');
                        }
                    });
                }),
            Filter::make('customer')->options(fn ($c, $ctx) => $this->customerOptions($c, $ctx))->whereIn('o.customer_uuid'),
            Filter::make('status')->options(fn ($c, $ctx) => $this->statusOptions($c, $ctx))->whereIn('o.status'),
        ];
    }

    public function groupings(): array
    {
        return [Grouping::month()];
    }

    public function defaultSort(): array
    {
        return ['orders', 'desc'];
    }

    public function kpis(ReportContext $context): array
    {
        return [
            Kpi::make('orders', 'SUM(r.orders)', Column::INTEGER, 'unit.orders'),
            Kpi::make('carriers', 'COUNT(r.carrier)', Column::INTEGER, 'unit.carriers'),
            Kpi::make('top_share', 'MAX(r.share)', Column::PERCENT, 'unit.percent', 1),
            Kpi::make('weight', 'SUM(r.weight) / 1000.0', Column::DECIMAL, 'unit.tonnes', 1),
            Kpi::make('distance', 'SUM(r.distance)', Column::DISTANCE, 'unit.km', 0),
        ];
    }

    protected function carrierOptions(ConnectionInterface $connection, ReportContext $context): array
    {
        $vendors = $connection->table('vendors')
            ->where('company_uuid', $context->companyUuid)
            ->whereNull('deleted_at')
            ->orderBy('name')
            ->limit(1000)
            ->get(['uuid as value', 'name as label'])
            ->map(fn ($row) => ['value' => $row->value, 'label' => (string) $row->label])
            ->all();
        $vendors = ThaiSort::options($vendors);

        // รถของบริษัท stays first.
        return [['value' => static::OWN_FLEET), 'label' => ReportText::get('carrier.own_fleet', [], $context->locale)], ...$vendors];
    }

    public function builderConfig(): ?array
    {
        return BuilderConfigs::orders(['public_id', 'status', 'facilitator_type', 'distance', 'created_at'], 'created_at');
    }
}
