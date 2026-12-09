<?php

namespace Fleetbase\FleetOps\Reporting;

use Fleetbase\FleetOps\Reporting\Support\ReportException;
use Fleetbase\FleetOps\Reporting\Templates\CarrierAllocation;
use Fleetbase\FleetOps\Reporting\Templates\DailyShipmentSummary;
use Fleetbase\FleetOps\Reporting\Templates\FuelMileage;
use Fleetbase\FleetOps\Reporting\Templates\MaintenanceInspection;
use Fleetbase\FleetOps\Reporting\Templates\OrderFulfillment;
use Fleetbase\FleetOps\Reporting\Templates\ReportTemplate;

/**
 * The standard reports, in code: the same for every company, never stored as rows.
 *
 * The catalogue lists them by group in the order the report centre shows them, together with the
 * reports that are planned but not available yet ("เร็วๆ นี้"); those have no template.
 */
class ReportTemplateRegistry
{
    public const GROUPS = ['operations', 'fleet', 'carriers', 'finance'];

    /**
     * Catalogue order: [group, key, template class or null when coming soon].
     */
    public const CATALOGUE = [
        ['operations', 'daily-shipment', DailyShipmentSummary::class],
        ['operations', 'order-fulfillment', OrderFulfillment::class],
        ['operations', 'on-time', null],
        ['operations', 'pod-status', null],
        ['operations', 'in-transit', null],
        ['fleet', 'fuel-mileage', FuelMileage::class],
        ['fleet', 'maintenance-inspection', MaintenanceInspection::class],
        ['fleet', 'utilization', null],
        ['carriers', 'carrier-allocation', CarrierAllocation::class],
        ['finance', 'freight-cost', null],
        ['finance', 'cost-per-km', null],
    ];

    /** @var array<string, ReportTemplate> */
    protected array $templates = [];

    public function __construct()
    {
        foreach (static::CATALOGUE as [, $key, $class]) {
            if ($class !== null) {
                $this->templates[$key] = new $class();
            }
        }
    }

    /** @return array<string, ReportTemplate> */
    public function all(): array
    {
        return $this->templates;
    }

    public function has(string $key): bool
    {
        return isset($this->templates[$key]);
    }

    /**
     * @throws ReportException
     */
    public function get(string $key, ?string $locale = null): ReportTemplate
    {
        if (!isset($this->templates[$key])) {
            $planned = in_array($key, array_column(static::CATALOGUE, 1), true);
            throw new ReportException(ReportText::get($planned ? 'error.template_unavailable' : 'error.unknown_template', [], $locale), $planned ? 'template_unavailable' : 'unknown_template', 404);
        }

        return $this->templates[$key];
    }

    /**
     * The report centre's left-hand catalogue.
     */
    public function catalogue(?string $locale = null): array
    {
        $groups = [];
        foreach (static::GROUPS as $group) {
            $groups[$group] = ['key' => $group, 'label' => ReportText::get('group.' . $group, [], $locale), 'reports' => []];
        }

        foreach (static::CATALOGUE as [$group, $key, $class]) {
            $template                    = $this->templates[$key] ?? null;
            $groups[$group]['reports'][] = [
                'key'         => $key,
                'title'       => ReportText::get('template.' . $key . '.title', [], $locale),
                'description' => $template?->description($locale),
                'available'   => $template !== null && $template->available(),
                'badge'       => $template === null ? ReportText::get('badge.soon', [], $locale) : null,
            ];
        }

        return array_values($groups);
    }
}
