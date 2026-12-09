<?php

namespace Fleetbase\Tests\Support;

use Carbon\CarbonImmutable;
use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\Support\DateRange;
use Illuminate\Database\SQLiteConnection;
use Illuminate\Support\Str;

/**
 * An in-memory database with the tables the standard reports read (real column names, only the columns
 * the reports use), plus helpers to seed records with sensible defaults.
 */
final class ReportDatabase
{
    public const COMPANY = 'company-1';
    public const OTHER   = 'company-2';

    public SQLiteConnection $connection;

    private int $sequence = 0;

    public function __construct()
    {
        $this->connection = new SQLiteConnection(new \PDO('sqlite::memory:'));
        $schema           = $this->connection->getSchemaBuilder();

        $tables = [
            'orders'                 => ['public_id', 'company_uuid', 'payload_uuid', 'tracking_number_uuid', 'customer_uuid', 'customer_type', 'facilitator_uuid', 'facilitator_type', 'driver_assigned_uuid', 'vehicle_assigned_uuid', 'status', 'type', 'distance:integer', 'time:integer', 'scheduled_at:datetime'],
            'payloads'               => ['public_id', 'company_uuid', 'pickup_uuid', 'dropoff_uuid'],
            'tracking_numbers'       => ['company_uuid', 'tracking_number'],
            'vehicles'               => ['public_id', 'company_uuid', 'name', 'plate_number', 'type', 'class', 'vendor_uuid'],
            'drivers'                => ['public_id', 'company_uuid', 'user_uuid', 'vendor_uuid'],
            'users'                  => ['company_uuid', 'name'],
            'contacts'               => ['public_id', 'company_uuid', 'name', 'type'],
            'vendors'                => ['public_id', 'company_uuid', 'name', 'type'],
            'entities'               => ['company_uuid', 'payload_uuid', 'weight', 'weight_unit'],
            'waypoints'              => ['company_uuid', 'payload_uuid', 'place_uuid', 'order:integer'],
            'fleets'                 => ['company_uuid', 'name'],
            'fleet_vehicles'         => ['fleet_uuid', 'vehicle_uuid'],
            'fuel_reports'           => ['public_id', 'company_uuid', 'vehicle_uuid', 'driver_uuid', 'volume', 'metric_unit', 'amount', 'currency', 'odometer', 'status'],
            'work_orders'            => ['public_id', 'company_uuid', 'target_type', 'target_uuid', 'status', 'opened_at:datetime', 'actual_cost'],
            'maintenances'           => ['public_id', 'company_uuid', 'maintainable_type', 'maintainable_uuid', 'status', 'scheduled_at:datetime', 'completed_at:datetime', 'total_cost'],
            'maintenance_schedules'  => ['company_uuid', 'subject_type', 'subject_uuid', 'status', 'next_due_date:date'],
            'inspection_submissions' => ['company_uuid', 'vehicle_uuid', 'result', 'failed_items:integer', 'submitted_at:datetime'],
        ];

        foreach ($tables as $name => $columns) {
            $schema->create($name, function ($table) use ($columns) {
                $table->increments('id');
                $table->string('uuid')->nullable();
                foreach ($columns as $column) {
                    [$column, $type] = array_pad(explode(':', $column), 2, 'string');
                    $table->{$type}($column)->nullable();
                }
                $table->dateTime('deleted_at')->nullable();
                $table->dateTime('created_at')->nullable();
                $table->dateTime('updated_at')->nullable();
            });
        }
    }

    public function context(string $from, string $to, string $now = '2026-12-09 05:00:00', string $company = self::COMPANY): ReportContext
    {
        return new ReportContext($company, DateRange::fromInput($from, $to, 'Asia/Bangkok', 3), 'th', CarbonImmutable::parse($now, 'UTC'), 'บริษัท ทดสอบ');
    }

    public function insert(string $table, array $attributes): string
    {
        $uuid = $attributes['uuid'] ?? (string) Str::uuid();
        $this->connection->table($table)->insert(array_merge([
            'uuid'         => $uuid,
            'created_at'   => '2026-12-01 03:00:00',
            'updated_at'   => '2026-12-01 03:00:00',
        ], in_array($table, ['fleet_vehicles'], true) ? [] : ['company_uuid' => self::COMPANY], $attributes));

        return $uuid;
    }

    public function customer(string $name, string $company = self::COMPANY): string
    {
        return $this->insert('contacts', ['name' => $name, 'type' => 'customer', 'company_uuid' => $company]);
    }

    public function vehicle(string $plate, string $type = 'truck', array $attributes = []): string
    {
        return $this->insert('vehicles', array_merge(['plate_number' => $plate, 'name' => $plate, 'type' => $type], $attributes));
    }

    public function driver(string $name, array $attributes = []): string
    {
        $user = $this->insert('users', ['name' => $name]);

        return $this->insert('drivers', array_merge(['user_uuid' => $user], $attributes));
    }

    /**
     * An order with its payload, tracking number, optional entities (weights in kg) and waypoints.
     *
     * @param array{customer?: string, vehicle?: string, driver?: string, status?: string, scheduled_at?: string, created_at?: string, distance?: int, weights?: array, stops?: int, company?: string, facilitator?: string} $options
     */
    public function order(array $options = []): string
    {
        $company  = $options['company'] ?? self::COMPANY;
        $sequence = ++$this->sequence;
        $payload  = $this->insert('payloads', ['company_uuid' => $company, 'dropoff_uuid' => 'place-' . $sequence]);
        $tracking = $this->insert('tracking_numbers', ['company_uuid' => $company, 'tracking_number' => sprintf('DSV%010dTH', $sequence)]);

        foreach ($options['weights'] ?? [] as $weight) {
            [$value, $unit] = is_array($weight) ? $weight : [$weight, 'kg'];
            $this->insert('entities', ['company_uuid' => $company, 'payload_uuid' => $payload, 'weight' => (string) $value, 'weight_unit' => $unit]);
        }

        for ($i = 0; $i < ($options['stops'] ?? 0); $i++) {
            $this->insert('waypoints', ['company_uuid' => $company, 'payload_uuid' => $payload, 'order' => $i]);
        }

        $created = $options['created_at'] ?? '2026-12-01 03:00:00';

        return $this->insert('orders', [
            'public_id'             => 'order_' . $sequence,
            'company_uuid'          => $company,
            'payload_uuid'          => $payload,
            'tracking_number_uuid'  => $tracking,
            'customer_uuid'         => $options['customer'] ?? null,
            'customer_type'         => isset($options['customer']) ? 'Fleetbase\\FleetOps\\Models\\Contact' : null,
            'facilitator_uuid'      => $options['facilitator'] ?? null,
            'facilitator_type'      => isset($options['facilitator']) ? 'Fleetbase\\FleetOps\\Models\\Vendor' : null,
            'vehicle_assigned_uuid' => $options['vehicle'] ?? null,
            'driver_assigned_uuid'  => $options['driver'] ?? null,
            'status'                => $options['status'] ?? 'created',
            'distance'              => $options['distance'] ?? 0,
            'scheduled_at'          => $options['scheduled_at'] ?? null,
            'created_at'            => $created,
            'updated_at'            => $created,
            'deleted_at'            => $options['deleted_at'] ?? null,
        ]);
    }
}
