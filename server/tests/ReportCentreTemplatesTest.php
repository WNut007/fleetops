<?php

use Fleetbase\FleetOps\Reporting\ReportRequest;
use Fleetbase\FleetOps\Reporting\ReportRunner;
use Fleetbase\FleetOps\Reporting\ReportTemplateRegistry;
use Fleetbase\FleetOps\Reporting\Templates\CarrierAllocation;
use Fleetbase\FleetOps\Reporting\Templates\DailyShipmentSummary;
use Fleetbase\FleetOps\Reporting\Templates\FuelMileage;
use Fleetbase\FleetOps\Reporting\Templates\MaintenanceInspection;
use Fleetbase\FleetOps\Reporting\Templates\OrderFulfillment;
use Fleetbase\Tests\Support\ReportDatabase;

function reportKpis(array $result): array
{
    return array_column($result['kpis'], null, 'key');
}

function reportRowsBy(array $result, string $key): array
{
    $rows = [];
    foreach ($result['rows'] as $row) {
        $rows[$row['values'][$key]] = $row;
    }

    return $rows;
}

test('T1 daily shipment summary: trips with customer, plate, type, driver, stops, weight, distance and status', function () {
    $db       = new ReportDatabase();
    $customer = $db->customer('ห้างฯ ตัวอย่าง A');
    $truck    = $db->vehicle('70-1234 กทม.', 'truck', ['class' => '6 ล้อ']);
    $driver   = $db->driver('สมปอง ก.');

    $db->order(['customer' => $customer, 'vehicle' => $truck, 'driver' => $driver, 'status' => 'completed', 'distance' => 48200, 'stops' => 5, 'weights' => [1000, [260000, 'g']], 'created_at' => '2026-12-08 02:00:00']);
    $db->order(['customer' => $customer, 'vehicle' => $truck, 'driver' => $driver, 'status' => 'completed', 'distance' => 112600, 'weights' => [8400], 'created_at' => '2026-12-08 03:00:00']);
    $db->order(['status' => 'dispatched', 'distance' => 22100, 'weights' => [[0.32, 't']], 'created_at' => '2026-12-09 03:00:00']);
    $db->order(['status' => 'canceled', 'created_at' => '2026-12-09 04:00:00']);

    $runner  = new ReportRunner($db->connection);
    $context = $db->context('2026-12-01', '2026-12-09');
    $result  = $runner->run(new DailyShipmentSummary(), $context, new ReportRequest());

    $first = $result['rows'][0];
    expect(array_column($result['columns'], 'key'))->toBe(['date', 'tracking_number', 'customer', 'plate', 'vehicle_size', 'driver', 'stops', 'weight', 'distance', 'status'])
        ->and($first['display'])->toMatchArray([
            'date'            => '8 ธ.ค. 2026',
            'tracking_number' => 'DSV0000000001TH',
            'customer'        => 'ห้างฯ ตัวอย่าง A',
            'plate'           => '70-1234 กทม.',
            'vehicle_size'    => '6 ล้อ',
            'driver'          => 'สมปอง ก.',
            'stops'           => '5',
            'weight'          => '1,260',
            'distance'        => '48.2',
            'status'          => 'เสร็จสิ้น',
        ])
        ->and($result['rows'][1]['values']['stops'])->toEqual(1) // a single drop-off
        ->and($result['rows'][2]['display']['weight'])->toBe('320')
        ->and($result['rows'][3]['display']['customer'])->toBe('—');

    $kpis = reportKpis($result);
    expect($kpis['trips']['display'])->toBe('4')
        ->and($kpis['stops']['value'])->toEqual(8)
        ->and($kpis['weight']['display'])->toBe('10.0')          // 9,980 kg = 10.0 t
        ->and($kpis['weight']['unit'])->toBe('ตัน')
        ->and($kpis['distance']['display'])->toBe('183')
        ->and($kpis['completed_rate']['display'])->toBe('50.0');

    // Filters: customer, status, vehicle type, driver.
    $filtered = $runner->run(new DailyShipmentSummary(), $context, new ReportRequest(filters: ['customer' => [$customer], 'status' => ['completed']]));
    expect($filtered['meta']['total'])->toBe(2);
    expect($runner->run(new DailyShipmentSummary(), $context, new ReportRequest(filters: ['vehicle_size' => '6 ล้อ']))['meta']['total'])->toBe(2)
        ->and($runner->run(new DailyShipmentSummary(), $context, new ReportRequest(filters: ['driver' => [$driver]]))['meta']['total'])->toBe(2);

    // Filter options come from the company's own data.
    $definition = $runner->definition(new DailyShipmentSummary(), $context);
    $filters    = array_column($definition['filters'], null, 'key');
    expect($filters['customer']['options'])->toBe([['value' => $customer, 'label' => 'ห้างฯ ตัวอย่าง A']])
        ->and($filters['vehicle_size']['options'])->toBe([['value' => '6 ล้อ', 'label' => '6 ล้อ']])
        ->and(array_column($filters['status']['options'], 'label'))->toContain('เสร็จสิ้น', 'ยกเลิกแล้ว');
});

test('T2 order fulfillment: completed and waiting orders, assignment or รอจัดรถ, age of open orders', function () {
    $db      = new ReportDatabase();
    $vehicle = $db->vehicle('82-5521 ชบ.');
    $driver  = $db->driver('วีระ ร.');

    $db->order(['status' => 'completed', 'vehicle' => $vehicle, 'driver' => $driver, 'created_at' => '2026-12-08 05:00:00']);
    $db->order(['status' => 'created', 'created_at' => '2026-12-06 05:00:00']);   // waiting 72 h
    $db->order(['status' => 'created', 'created_at' => '2026-12-09 01:00:00']);   // waiting 4 h
    $db->order(['status' => 'dispatched', 'driver' => $driver, 'created_at' => '2026-12-09 02:00:00']);

    $runner  = new ReportRunner($db->connection);
    $context = $db->context('2026-12-01', '2026-12-09', '2026-12-09 05:00:00');
    $result  = $runner->run(new OrderFulfillment(), $context, new ReportRequest(grouping: 'none'));

    expect(array_column($result['columns'], 'key'))->toBe(['tracking_number', 'customer', 'created_at', 'scheduled_at', 'status', 'assignment', 'age_hours']);

    $byTracking = reportRowsBy($result, 'tracking_number');
    expect($byTracking['DSV0000000001TH']['display']['assignment'])->toBe('วีระ ร. / 82-5521 ชบ.')
        ->and($byTracking['DSV0000000001TH']['values']['age_hours'])->toBeNull()
        ->and($byTracking['DSV0000000002TH']['display']['assignment'])->toBe('รอจัดรถ')
        ->and($byTracking['DSV0000000002TH']['values']['age_hours'])->toEqual(72)
        ->and($byTracking['DSV0000000002TH']['display']['created_at'])->toBe('6 ธ.ค. 2026 12:00')
        ->and($byTracking['DSV0000000004TH']['display']['assignment'])->toBe('วีระ ร. / —');

    $kpis = reportKpis($result);
    expect($kpis['orders']['value'])->toEqual(4)
        ->and($kpis['completed']['value'])->toEqual(1)
        ->and($kpis['pending']['value'])->toEqual(2)
        ->and($kpis['oldest_pending']['display'])->toBe('3 วัน');

    expect($runner->run(new OrderFulfillment(), $context, new ReportRequest(filters: ['state' => ['pending']]))['meta']['total'])->toBe(2)
        ->and($runner->run(new OrderFulfillment(), $context, new ReportRequest(filters: ['state' => ['in_progress']]))['meta']['total'])->toBe(1)
        ->and($runner->run(new OrderFulfillment(), $context, new ReportRequest(filters: ['state' => ['completed', 'in_progress']]))['meta']['total'])->toBe(2);
});

test('T3 fuel and mileage: litres, baht, distance from odometers, km per litre and cost per km per vehicle', function () {
    $db  = new ReportDatabase();
    $a   = $db->vehicle('70-1234 กทม.');
    $b   = $db->vehicle('82-5521 ชบ.', 'van');
    $db->vehicle('ไม่เติมน้ำมัน');
    $fleet = $db->insert('fleets', ['name' => 'สายเหนือ']);
    $db->insert('fleet_vehicles', ['fleet_uuid' => $fleet, 'vehicle_uuid' => $a]);

    // Vehicle A: 3 fills, 100 L, ฿3,300.00 (in satang), odometer 1,000 → 1,500 km.
    $db->insert('fuel_reports', ['vehicle_uuid' => $a, 'volume' => '40', 'metric_unit' => 'L', 'amount' => '132000', 'odometer' => '1000', 'created_at' => '2026-12-02 03:00:00']);
    $db->insert('fuel_reports', ['vehicle_uuid' => $a, 'volume' => '30', 'metric_unit' => 'L', 'amount' => '99000', 'odometer' => '1250', 'created_at' => '2026-12-05 03:00:00']);
    $db->insert('fuel_reports', ['vehicle_uuid' => $a, 'volume' => '30', 'metric_unit' => 'L', 'amount' => '99000', 'odometer' => '1500', 'created_at' => '2026-12-08 03:00:00']);
    // Vehicle B: 1 fill, no distance yet.
    $db->insert('fuel_reports', ['vehicle_uuid' => $b, 'volume' => '20', 'metric_unit' => 'L', 'amount' => '66000', 'odometer' => '9000', 'created_at' => '2026-12-03 03:00:00']);
    // Outside the range.
    $db->insert('fuel_reports', ['vehicle_uuid' => $a, 'volume' => '50', 'metric_unit' => 'L', 'amount' => '165000', 'odometer' => '500', 'created_at' => '2026-11-20 03:00:00']);

    $runner  = new ReportRunner($db->connection);
    $context = $db->context('2026-12-01', '2026-12-09');
    $result  = $runner->run(new FuelMileage(), $context, new ReportRequest());

    expect($result['meta']['total'])->toBe(2);
    $rows = reportRowsBy($result, 'plate');
    expect($rows['70-1234 กทม.']['display'])->toMatchArray([
        'fills'        => '3',
        'litres'       => '100.0',
        'fuel_cost'    => '3,300.00',
        'distance'     => '500',
        'km_per_litre' => '5.00',
        'cost_per_km'  => '6.60',
    ])
        ->and($rows['82-5521 ชบ.']['display']['km_per_litre'])->toBe('—')
        ->and($rows['82-5521 ชบ.']['display']['vehicle_size'])->toBe('รถตู้'); // no class: the type's Thai label

    expect($result['totals']['display'])->toMatchArray(['litres' => '120.0', 'fuel_cost' => '3,960.00', 'distance' => '500', 'km_per_litre' => '4.17', 'cost_per_km' => '7.92']);

    $kpis = reportKpis($result);
    expect($kpis['litres']['display'])->toBe('120')
        ->and($kpis['fuel_cost']['display'])->toBe('3,960')
        ->and($kpis['km_per_litre']['display'])->toBe('4.17');

    // Per month.
    $monthly = $runner->run(new FuelMileage(), $db->context('2026-11-01', '2026-12-09'), new ReportRequest(grouping: 'month'));
    expect(array_column($monthly['groups'], 'label'))->toBe(['พ.ย. 2026', 'ธ.ค. 2026'])
        ->and($monthly['meta']['total'])->toBe(3);

    // Fleet filter.
    expect($runner->run(new FuelMileage(), $context, new ReportRequest(filters: ['fleet' => [$fleet]]))['meta']['total'])->toBe(1);
});

test('T4 maintenance and inspection: work orders, cost, last and next service, inspections and overdue per vehicle', function () {
    $db          = new ReportDatabase();
    $a           = $db->vehicle('70-1234 กทม.');
    $b           = $db->vehicle('82-5521 ชบ.');
    $vehicleType = 'Fleetbase\\FleetOps\\Models\\Vehicle';

    $db->insert('work_orders', ['target_type' => $vehicleType, 'target_uuid' => $a, 'status' => 'open', 'opened_at' => '2026-12-02 03:00:00']);
    $db->insert('work_orders', ['target_type' => $vehicleType, 'target_uuid' => $a, 'status' => 'completed', 'opened_at' => '2026-12-03 03:00:00']);
    $db->insert('work_orders', ['target_type' => $vehicleType, 'target_uuid' => $a, 'status' => 'open', 'opened_at' => '2026-10-01 03:00:00']); // outside
    $db->insert('maintenances', ['maintainable_type' => $vehicleType, 'maintainable_uuid' => $a, 'status' => 'completed', 'completed_at' => '2026-12-04 03:00:00', 'total_cost' => '750000']);
    $db->insert('maintenances', ['maintainable_type' => $vehicleType, 'maintainable_uuid' => $a, 'status' => 'completed', 'completed_at' => '2026-09-04 03:00:00', 'total_cost' => '100000']);
    $db->insert('maintenance_schedules', ['subject_type' => $vehicleType, 'subject_uuid' => $a, 'status' => 'active', 'next_due_date' => '2026-12-01']);
    $db->insert('maintenance_schedules', ['subject_type' => $vehicleType, 'subject_uuid' => $b, 'status' => 'active', 'next_due_date' => '2027-01-15']);
    $db->insert('inspection_submissions', ['vehicle_uuid' => $a, 'result' => 'pass', 'failed_items' => 0, 'submitted_at' => '2026-12-05 03:00:00']);
    $db->insert('inspection_submissions', ['vehicle_uuid' => $a, 'result' => 'fail', 'failed_items' => 2, 'submitted_at' => '2026-12-06 03:00:00']);
    $db->insert('inspection_submissions', ['vehicle_uuid' => $b, 'result' => 'pass', 'failed_items' => 1, 'submitted_at' => '2026-12-06 03:00:00']);

    $result = (new ReportRunner($db->connection))->run(new MaintenanceInspection(), $db->context('2026-12-01', '2026-12-09'), new ReportRequest());
    $rows   = reportRowsBy($result, 'plate');

    expect($result['meta']['total'])->toBe(2)
        ->and($rows['70-1234 กทม.']['display'])->toMatchArray([
            'work_orders'        => '2',
            'open_work_orders'   => '1',
            'maintenance_cost'   => '7,500.00',
            'last_service'       => '4 ธ.ค. 2026 10:00',
            'next_service'       => '1 ธ.ค. 2026',
            'inspections'        => '2',
            'failed_inspections' => '1',
            'overdue'            => 'ใช่',
        ])
        ->and($rows['82-5521 ชบ.']['display'])->toMatchArray(['next_service' => '15 ม.ค. 2027', 'overdue' => 'ไม่', 'failed_inspections' => '1', 'last_service' => '—']);

    $kpis = reportKpis($result);
    expect($kpis['vehicles']['value'])->toEqual(2)
        ->and($kpis['work_orders']['value'])->toEqual(2)
        ->and($kpis['maintenance_cost']['display'])->toBe('7,500')
        ->and($kpis['failed_inspections']['value'])->toEqual(2)
        ->and($kpis['overdue']['value'])->toEqual(1);
});

test('T5 carrier allocation: orders, share, weight and distance per carrier, own fleet included', function () {
    $db      = new ReportDatabase();
    $carrier = $db->insert('vendors', ['name' => 'ขนส่งดี จำกัด']);
    $other   = $db->insert('vendors', ['name' => 'รถร่วม ส.']);
    $partner = $db->vehicle('71-0088 กทม.', 'truck', ['vendor_uuid' => $other]);

    $db->order(['facilitator' => $carrier, 'distance' => 10000, 'weights' => [500]]);
    $db->order(['facilitator' => $carrier, 'distance' => 20000, 'weights' => [500]]);
    $db->order(['vehicle' => $partner, 'distance' => 5000]);   // carrier from the vehicle's vendor
    $db->order(['distance' => 1000]);                          // own fleet

    $runner  = new ReportRunner($db->connection);
    $context = $db->context('2026-12-01', '2026-12-09');
    $result  = $runner->run(new CarrierAllocation(), $context, new ReportRequest());
    $rows    = reportRowsBy($result, 'carrier');

    expect($result['meta']['total'])->toBe(3)
        ->and($result['rows'][0]['display']['carrier'])->toBe('ขนส่งดี จำกัด')
        ->and($rows['ขนส่งดี จำกัด']['display'])->toMatchArray(['orders' => '2', 'share' => '50.0', 'weight' => '1,000', 'distance' => '30.0'])
        ->and($rows['รถร่วม ส.']['display']['share'])->toBe('25.0');

    $own = array_values(array_filter($result['rows'], fn ($row) => $row['values']['carrier'] === null))[0];
    expect($own['display']['carrier'])->toBe('รถของบริษัท')
        ->and($result['totals']['display']['share'])->toBe('100.0');

    $kpis = reportKpis($result);
    expect($kpis['orders']['value'])->toEqual(4)
        ->and($kpis['carriers']['value'])->toEqual(2)
        ->and($kpis['top_share']['display'])->toBe('50.0');

    expect($runner->run(new CarrierAllocation(), $context, new ReportRequest(filters: ['carrier' => [CarrierAllocation::OWN_FLEET]]))['meta']['total'])->toBe(1)
        ->and($runner->run(new CarrierAllocation(), $context, new ReportRequest(filters: ['carrier' => [$carrier, CarrierAllocation::OWN_FLEET]]))['totals']['count'])->toBe(2);
});

test('the catalogue lists the standard reports by group with coming-soon entries', function () {
    $catalogue = (new ReportTemplateRegistry())->catalogue('th');
    $groups    = array_column($catalogue, null, 'key');

    expect(array_column($catalogue, 'label'))->toBe(['การปฏิบัติการ', 'รถและคนขับ', 'ผู้รับเหมาขนส่ง', 'ต้นทุนและการเงิน'])
        ->and(array_column($groups['operations']['reports'], 'title'))->toBe(['สรุปการจัดส่งประจำวัน', 'ออเดอร์สำเร็จ / รอจัดรถ', 'ส่งตรงเวลา (OTD / SLA)', 'สถานะ POD', 'ระหว่างขนส่ง / ล่าช้า'])
        ->and(array_column($groups['operations']['reports'], 'available'))->toBe([true, true, false, false, false])
        ->and($groups['finance']['reports'][0]['badge'])->toBe('เร็วๆ นี้')
        ->and(array_keys((new ReportTemplateRegistry())->all()))->toBe(['daily-shipment', 'order-fulfillment', 'fuel-mileage', 'maintenance-inspection', 'carrier-allocation']);
});

test('vehicle size is the class, else the Thai type label, for column, filter and group-by alike', function () {
    $db     = new ReportDatabase();
    $ten    = $db->vehicle('70-0010 กทม.', 'truck', ['class' => '10 ล้อ']);
    $four   = $db->vehicle('70-0004 กทม.', 'pickup', ['class' => ' 4 ล้อ ']);   // trimmed
    $custom = $db->vehicle('70-0099 กทม.', 'truck', ['class' => 'รถเครน']);    // non-standard class
    $van    = $db->vehicle('70-0002 กทม.', 'van', ['class' => '']);           // falls back to the type
    foreach ([$ten, $ten, $four, $custom, $van] as $vehicle) {
        $db->order(['vehicle' => $vehicle, 'distance' => 1000]);
    }

    $runner  = new ReportRunner($db->connection);
    $context = $db->context('2026-12-01', '2026-12-09');

    // Standard sizes first, in the standard order; then other values A–Z.
    $options = array_column($runner->definition(new DailyShipmentSummary(), $context)['filters'], null, 'key')['vehicle_size']['options'];
    expect(array_column($options, 'value'))->toBe(['4 ล้อ', '10 ล้อ', 'รถเครน', 'รถตู้']);

    expect($runner->run(new DailyShipmentSummary(), $context, new ReportRequest(filters: ['vehicle_size' => ['10 ล้อ', 'รถตู้']]))['meta']['total'])->toBe(3);

    $grouped = $runner->run(new DailyShipmentSummary(), $context, new ReportRequest(grouping: 'vehicle_size'));
    $groups  = array_column($grouped['groups'], 'count', 'label');
    // Fixed rank, not text order: 4 ล้อ before 10 ล้อ; then non-standard values in Thai order.
    expect(array_keys($groups))->toBe(['4 ล้อ', '10 ล้อ', 'รถเครน', 'รถตู้'])
        ->and($groups['10 ล้อ'])->toBe(2)
        ->and(array_values(array_unique(array_column($grouped['rows'], 'group'))))->toBe(['4 ล้อ', '10 ล้อ', 'รถเครน', 'รถตู้'])
        ->and(array_column($grouped['columns'], 'label'))->toContain('ขนาดรถ');

    expect(Fleetbase\FleetOps\Reporting\Support\VehicleSize::sort(['อื่นๆ', 'x', '22 ล้อ (หัวลาก+หาง)', '4 ล้อจัมโบ้', '4 ล้อ']))
        ->toBe(['4 ล้อ', '4 ล้อจัมโบ้', '22 ล้อ (หัวลาก+หาง)', 'อื่นๆ', 'x']);
});

test('sorting by ขนาดรถ follows the standard rank both ways, non-standard after, empty last', function () {
    $db = new ReportDatabase();
    foreach ([['70-1', '22 ล้อ (หัวลาก+หาง)'], ['70-2', 'รถเครน'], ['70-3', '4 ล้อ'], ['70-4', '10 ล้อ'], ['70-5', '4 ล้อจัมโบ้']] as [$plate, $class]) {
        $db->order(['vehicle' => $db->vehicle($plate, 'truck', ['class' => $class])]);
    }
    $db->order([]); // no vehicle

    $runner  = new ReportRunner($db->connection);
    $context = $db->context('2026-12-01', '2026-12-09');
    $sizes   = fn (string $direction) => array_map(
        fn ($row) => $row['values']['vehicle_size'],
        $runner->run(new DailyShipmentSummary(), $context, new ReportRequest(sort: 'vehicle_size', direction: $direction))['rows'],
    );

    expect($sizes('asc'))->toBe(['4 ล้อ', '4 ล้อจัมโบ้', '10 ล้อ', '22 ล้อ (หัวลาก+หาง)', 'รถเครน', null])
        ->and($sizes('desc'))->toBe([null, 'รถเครน', '22 ล้อ (หัวลาก+หาง)', '10 ล้อ', '4 ล้อจัมโบ้', '4 ล้อ']);
});

test('name filter options are in Thai dictionary order', function () {
    $db = new ReportDatabase();
    foreach (['ไทยขนส่ง', 'กรุงเทพ', 'เอเชีย', 'ขอนแก่น'] as $name) {
        $db->order(['customer' => $db->customer($name)]);
    }
    $context = $db->context('2026-12-01', '2026-12-09');
    $options = array_column((new ReportRunner($db->connection))->definition(new DailyShipmentSummary(), $context)['filters'], null, 'key')['customer']['options'];

    // Leading vowels (เ, ไ) are skipped by Thai collation: เอเชีย sorts under อ, ไทยขนส่ง under ท.
    $expected = Fleetbase\FleetOps\Reporting\Support\ThaiSort::collator()
        ? ['กรุงเทพ', 'ขอนแก่น', 'ไทยขนส่ง', 'เอเชีย']
        : ['กรุงเทพ', 'ขอนแก่น', 'เอเชีย', 'ไทยขนส่ง'];
    expect(array_column($options, 'label'))->toBe($expected);
});

test('ThaiSort falls back to a plain comparison without intl', function () {
    $sort = Fleetbase\FleetOps\Reporting\Support\ThaiSort::class;
    try {
        $sort::reset(false);
        expect($sort::collator())->toBeNull()
            ->and($sort::sort(['ข', 'ก', 'B', 'a']))->toBe(['B', 'a', 'ก', 'ข'])
            ->and($sort::options([['label' => 'ข'], ['label' => 'ก']]))->toBe([['label' => 'ก'], ['label' => 'ข']]);
    } finally {
        $sort::reset();
    }
});
