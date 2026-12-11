<?php

namespace Fleetbase\FleetOps\Reporting;

/**
 * Text the report centre shows or writes into exports: template titles, column / filter / KPI labels,
 * units, status labels and error messages.
 *
 * The server needs its own copy because exports are written without the console. Status labels are the
 * same Thai words as the console's shared status badges (console translations `ember-ui.status.*`);
 * keep the two in sync. Unknown keys fall back to English, then to the key itself.
 *
 * The language is the request's / user's locale when given, otherwise config('fleetops.server_text_locale').
 */
class ReportText
{
    public const TEXTS = [
        'th' => [
            // Catalogue groups
            'group.operations' => 'การปฏิบัติการ',
            'group.fleet'      => 'รถและคนขับ',
            'group.carriers'   => 'ผู้รับเหมาขนส่ง',
            'group.finance'    => 'ต้นทุนและการเงิน',
            'badge.standard'   => 'รายงานมาตรฐาน',
            'badge.soon'       => 'เร็วๆ นี้',

            // Templates
            'template.daily-shipment.title'               => 'สรุปการจัดส่งประจำวัน',
            'template.daily-shipment.description'         => 'จำนวนเที่ยว จุดส่ง น้ำหนัก ระยะทาง และสถานะ แยกตามวัน',
            'template.order-fulfillment.title'            => 'ออเดอร์สำเร็จ / รอจัดรถ',
            'template.order-fulfillment.description'      => 'ออเดอร์ที่ส่งสำเร็จและออเดอร์ที่ยังรอจัดรถ พร้อมอายุออเดอร์',
            'template.fuel-mileage.title'                 => 'น้ำมันและระยะทาง',
            'template.fuel-mileage.description'           => 'ปริมาณน้ำมัน ค่าน้ำมัน ระยะทาง และอัตราสิ้นเปลือง แยกตามรถ',
            'template.maintenance-inspection.title'       => 'ซ่อมบำรุงและตรวจสภาพ',
            'template.maintenance-inspection.description' => 'ใบสั่งงาน ค่าซ่อมบำรุง กำหนดเข้าศูนย์ และผลตรวจสภาพ แยกตามรถ',
            'template.carrier-allocation.title'           => 'สัดส่วนงานผู้รับเหมา',
            'template.carrier-allocation.description'     => 'จำนวนออเดอร์ น้ำหนัก และระยะทาง ของผู้รับเหมาขนส่งแต่ละราย',
            'template.on-time.title'                      => 'ส่งตรงเวลา (OTD / SLA)',
            'template.pod-status.title'                   => 'สถานะ POD',
            'template.in-transit.title'                   => 'ระหว่างขนส่ง / ล่าช้า',
            'template.utilization.title'                  => 'การใช้รถ',
            'template.freight-cost.title'                 => 'สรุปค่าขนส่ง',
            'template.cost-per-km.title'                  => 'ต้นทุนต่อ กม.',
            'template.incidents.title'                    => 'ปัญหา / อุบัติเหตุ',
            'template.geofence.title'                     => 'ออกนอกเขต Geofence',

            // Columns
            'column.date'               => 'วันที่',
            'column.tracking_number'    => 'เลขติดตามพัสดุ',
            'column.customer'           => 'ลูกค้า',
            'column.plate'              => 'ทะเบียนรถ',
            'column.vehicle'            => 'รถ',
            'column.vehicle_type'       => 'ประเภทรถ',
            'column.vehicle_size'       => 'ขนาดรถ',
            'column.driver'             => 'คนขับ',
            'column.stops'              => 'จุดส่ง',
            'column.weight'             => 'น้ำหนัก (กก.)',
            'column.distance'           => 'ระยะทาง (กม.)',
            'column.status'             => 'สถานะ',
            'column.created_at'         => 'สร้างเมื่อ',
            'column.scheduled_at'       => 'กำหนดส่ง',
            'column.assignment'         => 'คนขับ / รถ',
            'column.age_hours'          => 'อายุ (ชม.)',
            'column.fills'              => 'จำนวนครั้งที่เติม',
            'column.litres'             => 'ปริมาณ (ลิตร)',
            'column.fuel_cost'          => 'ค่าน้ำมัน (฿)',
            'column.km_per_litre'       => 'กม./ลิตร',
            'column.cost_per_km'        => 'ต้นทุน/กม. (฿)',
            'column.period'             => 'ช่วงเวลา',
            'column.work_orders'        => 'ใบสั่งงาน',
            'column.open_work_orders'   => 'ใบสั่งงานค้าง',
            'column.maintenance_cost'   => 'ค่าซ่อมบำรุง (฿)',
            'column.last_service'       => 'เข้าศูนย์ล่าสุด',
            'column.next_service'       => 'กำหนดเข้าศูนย์ถัดไป',
            'column.inspections'        => 'ตรวจสภาพ',
            'column.failed_inspections' => 'ตรวจไม่ผ่าน',
            'column.overdue'            => 'เกินกำหนด',
            'column.carrier'            => 'ผู้รับเหมาขนส่ง',
            'column.orders'             => 'ออเดอร์',
            'column.share'              => 'สัดส่วน (%)',

            // Filters and grouping
            'filter.date_range'             => 'ช่วงวันที่',
            'filter.customer'               => 'ลูกค้า',
            'filter.vehicle_type'           => 'ประเภทรถ',
            'filter.vehicle_size'           => 'ขนาดรถ',
            'filter.status'                 => 'สถานะ',
            'filter.driver'                 => 'คนขับ',
            'filter.vehicle'                => 'รถ',
            'filter.fleet'                  => 'กลุ่มรถ',
            'filter.carrier'                => 'ผู้รับเหมาขนส่ง',
            'filter.state'                  => 'สถานะออเดอร์',
            'group_by'                      => 'จัดกลุ่มตาม',
            'group.none'                    => 'ไม่จัดกลุ่ม',
            'group.date'                    => 'วันที่',
            'group.month'                   => 'เดือน',
            'group.customer'                => 'ลูกค้า',
            'group.vehicle'                 => 'รถ',
            'group.vehicle_size'            => 'ขนาดรถ',
            'group.driver'                  => 'คนขับ',
            'state.completed'               => 'สำเร็จ',
            'state.pending'                 => 'รอจัดรถ',
            'state.in_progress'             => 'กำลังดำเนินการ',
            'waiting_assignment'            => 'รอจัดรถ',
            'copy_title'                    => 'สำเนา – :title',
            'yes'                           => 'ใช่',
            'no'                            => 'ไม่',
            'none'                          => '—',
            'carrier.own_fleet'             => 'รถของบริษัท',
            'vehicle_type.truck'            => 'รถบรรทุก',
            'vehicle_type.van'              => 'รถตู้',
            'vehicle_type.pickup'           => 'รถกระบะ',
            'vehicle_type.car'              => 'รถยนต์',
            'vehicle_type.motorcycle'       => 'รถจักรยานยนต์',
            'vehicle_type.trailer'          => 'หางพ่วง',
            'vehicle_type.bus'              => 'รถโดยสาร',
            'vehicle_type.motorbike'        => 'รถจักรยานยนต์',
            'vehicle_type.reefer'           => 'รถห้องเย็น',
            'vehicle_type.container_truck'  => 'รถบรรทุกตู้คอนเทนเนอร์',
            'vehicle_type.tanker'           => 'รถบรรทุกแท็งก์',
            'vehicle_type.box_truck'        => 'รถบรรทุกตู้ทึบ',
            'vehicle_type.flatbed'          => 'รถบรรทุกพื้นเรียบ',
            'vehicle_type.forklift'         => 'รถยก',
            'vehicle_type.ev'               => 'รถไฟฟ้า',
            'vehicle_type.hybrid'           => 'รถไฮบริด',
            'vehicle_type.charging_trailer' => 'หางพ่วงชาร์จไฟ',

            // KPIs
            'kpi.trips'             => 'เที่ยวทั้งหมด',
            'kpi.stops'             => 'จุดส่ง',
            'kpi.weight'            => 'น้ำหนักรวม',
            'kpi.distance'          => 'ระยะทางรวม',
            'kpi.completed_rate'    => 'ส่งครบ',
            'kpi.completed'         => 'สำเร็จ',
            'kpi.pending'           => 'รอจัดรถ',
            'kpi.oldest_pending'    => 'รอนานสุด',
            'kpi.litres'            => 'น้ำมันรวม',
            'kpi.fuel_cost'         => 'ค่าน้ำมันรวม',
            'kpi.km_per_litre'      => 'อัตราสิ้นเปลืองเฉลี่ย',
            'kpi.cost_per_km'       => 'ต้นทุนต่อ กม.',
            'kpi.vehicles'          => 'จำนวนรถ',
            'kpi.work_orders'       => 'ใบสั่งงาน',
            'kpi.maintenance_cost'  => 'ค่าซ่อมบำรุงรวม',
            'kpi.failed_inspections'=> 'ตรวจไม่ผ่าน',
            'kpi.overdue'           => 'เกินกำหนดเข้าศูนย์',
            'kpi.carriers'          => 'ผู้รับเหมา',
            'kpi.orders'            => 'ออเดอร์ทั้งหมด',
            'kpi.top_share'         => 'สัดส่วนสูงสุด',

            // Units
            'unit.trips'        => 'เที่ยว',
            'unit.stops'        => 'จุด',
            'unit.tonnes'       => 'ตัน',
            'unit.kg'           => 'กก.',
            'unit.km'           => 'กม.',
            'unit.litres'       => 'ลิตร',
            'unit.baht'         => '฿',
            'unit.hours'        => 'ชม.',
            'unit.minutes'      => 'นาที',
            'unit.days'         => 'วัน',
            'unit.percent'      => '%',
            'unit.orders'       => 'ออเดอร์',
            'unit.vehicles'     => 'คัน',
            'unit.carriers'     => 'ราย',
            'unit.km_per_litre' => 'กม./ลิตร',
            'unit.baht_per_km'  => '฿/กม.',

            // Export sheet
            'export.report'        => 'รายงาน',
            'export.company'       => 'บริษัท',
            'export.date_range'    => 'ช่วงวันที่',
            'export.exported_at'   => 'ส่งออกเมื่อ',
            'export.total'         => 'รวม',
            'export.subtotal'      => 'รวม :group',
            'export.rows'          => ':count แถว',
            'export.page'          => 'หน้า :page / :pages',
            'export.ready_subject' => 'ไฟล์รายงานพร้อมดาวน์โหลด',
            'export.ready_message' => ':report (:format) พร้อมแล้ว ลิงก์ดาวน์โหลดใช้ได้ถึง :expires',
            'export.failed_subject'=> 'ส่งออกรายงานไม่สำเร็จ',
            'export.failed_message'=> 'ส่งออก :report ไม่สำเร็จ กรุณาลองอีกครั้ง',

            // Errors
            'error.date_range_required' => 'กรุณาเลือกช่วงวันที่',
            'error.date_range_invalid'  => 'ช่วงวันที่ไม่ถูกต้อง วันที่เริ่มต้องไม่เกินวันที่สิ้นสุด',
            'error.date_range_too_long' => 'ช่วงวันที่ยาวเกินไป เลือกได้ไม่เกิน :years ปี',
            'error.row_cap'             => 'รายงานนี้มี :count แถว เกินขีดจำกัด :cap แถว กรุณาลดช่วงวันที่หรือเพิ่มตัวกรอง',
            'error.pdf_row_cap'         => 'PDF ส่งออกได้ไม่เกิน :cap แถว (รายงานนี้มี :count แถว) กรุณาส่งออกเป็น Excel หรือลดช่วงวันที่',
            'error.unknown_template'    => 'ไม่พบรายงานนี้',
            'error.template_unavailable'=> 'รายงานนี้ยังไม่เปิดใช้งาน',
            'error.unknown_format'      => 'รูปแบบไฟล์ไม่รองรับ',
            'error.export_expired'      => 'ลิงก์ดาวน์โหลดหมดอายุแล้ว กรุณาส่งออกใหม่',
        ],
        'en' => [
            'group.operations' => 'Operations',
            'group.fleet'      => 'Vehicles and drivers',
            'group.carriers'   => 'Carriers',
            'group.finance'    => 'Cost and finance',
            'badge.standard'   => 'Standard report',
            'badge.soon'       => 'Coming soon',

            'template.daily-shipment.title'               => 'Daily Shipment Summary',
            'template.daily-shipment.description'         => 'Trips, stops, weight, distance and status by day',
            'template.order-fulfillment.title'            => 'Order Fulfillment / Pending',
            'template.order-fulfillment.description'      => 'Completed orders and orders waiting for a vehicle, with their age',
            'template.fuel-mileage.title'                 => 'Fuel Consumption & Mileage',
            'template.fuel-mileage.description'           => 'Fuel volume, cost, distance and efficiency per vehicle',
            'template.maintenance-inspection.title'       => 'Maintenance & Inspection',
            'template.maintenance-inspection.description' => 'Work orders, maintenance cost, service dates and inspection results per vehicle',
            'template.carrier-allocation.title'           => 'Carrier Volume Allocation',
            'template.carrier-allocation.description'     => 'Orders, weight and distance per carrier',
            'template.on-time.title'                      => 'On-time delivery (OTD / SLA)',
            'template.pod-status.title'                   => 'POD status',
            'template.in-transit.title'                   => 'In transit / delayed',
            'template.utilization.title'                  => 'Vehicle utilization',
            'template.freight-cost.title'                 => 'Freight cost summary',
            'template.cost-per-km.title'                  => 'Cost per km',
            'template.incidents.title'                    => 'Issues / incidents',
            'template.geofence.title'                     => 'Geofence exits',

            'column.date'               => 'Date',
            'column.tracking_number'    => 'Tracking no.',
            'column.customer'           => 'Customer',
            'column.plate'              => 'Plate',
            'column.vehicle'            => 'Vehicle',
            'column.vehicle_type'       => 'Vehicle type',
            'column.vehicle_size'       => 'Vehicle size',
            'column.driver'             => 'Driver',
            'column.stops'              => 'Stops',
            'column.weight'             => 'Weight (kg)',
            'column.distance'           => 'Distance (km)',
            'column.status'             => 'Status',
            'column.created_at'         => 'Created',
            'column.scheduled_at'       => 'Scheduled',
            'column.assignment'         => 'Driver / vehicle',
            'column.age_hours'          => 'Age (h)',
            'column.fills'              => 'Fills',
            'column.litres'             => 'Volume (L)',
            'column.fuel_cost'          => 'Fuel cost (฿)',
            'column.km_per_litre'       => 'km/L',
            'column.cost_per_km'        => 'Cost/km (฿)',
            'column.period'             => 'Period',
            'column.work_orders'        => 'Work orders',
            'column.open_work_orders'   => 'Open work orders',
            'column.maintenance_cost'   => 'Maintenance cost (฿)',
            'column.last_service'       => 'Last service',
            'column.next_service'       => 'Next service',
            'column.inspections'        => 'Inspections',
            'column.failed_inspections' => 'Failed',
            'column.overdue'            => 'Overdue',
            'column.carrier'            => 'Carrier',
            'column.orders'             => 'Orders',
            'column.share'              => 'Share (%)',

            'filter.date_range'             => 'Date range',
            'filter.customer'               => 'Customer',
            'filter.vehicle_type'           => 'Vehicle type',
            'filter.vehicle_size'           => 'Vehicle size',
            'filter.status'                 => 'Status',
            'filter.driver'                 => 'Driver',
            'filter.vehicle'                => 'Vehicle',
            'filter.fleet'                  => 'Fleet',
            'filter.carrier'                => 'Carrier',
            'filter.state'                  => 'Order state',
            'group_by'                      => 'Group by',
            'group.none'                    => 'No grouping',
            'group.date'                    => 'Date',
            'group.month'                   => 'Month',
            'group.customer'                => 'Customer',
            'group.vehicle'                 => 'Vehicle',
            'group.vehicle_size'            => 'Vehicle size',
            'group.driver'                  => 'Driver',
            'state.completed'               => 'Completed',
            'state.pending'                 => 'Waiting for a vehicle',
            'state.in_progress'             => 'In progress',
            'waiting_assignment'            => 'Waiting for a vehicle',
            'copy_title'                    => 'Copy of :title',
            'yes'                           => 'Yes',
            'no'                            => 'No',
            'none'                          => '—',
            'carrier.own_fleet'             => 'Own fleet',
            'vehicle_type.truck'            => 'Truck',
            'vehicle_type.van'              => 'Van',
            'vehicle_type.pickup'           => 'Pickup',
            'vehicle_type.car'              => 'Car',
            'vehicle_type.motorcycle'       => 'Motorcycle',
            'vehicle_type.trailer'          => 'Trailer',
            'vehicle_type.bus'              => 'Bus',
            'vehicle_type.motorbike'        => 'Motorbike',
            'vehicle_type.reefer'           => 'Reefer',
            'vehicle_type.container_truck'  => 'Container truck',
            'vehicle_type.tanker'           => 'Tanker',
            'vehicle_type.box_truck'        => 'Box truck',
            'vehicle_type.flatbed'          => 'Flatbed',
            'vehicle_type.forklift'         => 'Forklift',
            'vehicle_type.ev'               => 'Electric vehicle',
            'vehicle_type.hybrid'           => 'Hybrid',
            'vehicle_type.charging_trailer' => 'Charging trailer',

            'kpi.trips'             => 'Trips',
            'kpi.stops'             => 'Stops',
            'kpi.weight'            => 'Total weight',
            'kpi.distance'          => 'Total distance',
            'kpi.completed_rate'    => 'Completed',
            'kpi.completed'         => 'Completed',
            'kpi.pending'           => 'Waiting for a vehicle',
            'kpi.oldest_pending'    => 'Oldest waiting',
            'kpi.litres'            => 'Total fuel',
            'kpi.fuel_cost'         => 'Total fuel cost',
            'kpi.km_per_litre'      => 'Average efficiency',
            'kpi.cost_per_km'       => 'Cost per km',
            'kpi.vehicles'          => 'Vehicles',
            'kpi.work_orders'       => 'Work orders',
            'kpi.maintenance_cost'  => 'Total maintenance cost',
            'kpi.failed_inspections'=> 'Failed inspections',
            'kpi.overdue'           => 'Overdue for service',
            'kpi.carriers'          => 'Carriers',
            'kpi.orders'            => 'Orders',
            'kpi.top_share'         => 'Largest share',

            'unit.trips'        => 'trips',
            'unit.stops'        => 'stops',
            'unit.tonnes'       => 't',
            'unit.kg'           => 'kg',
            'unit.km'           => 'km',
            'unit.litres'       => 'L',
            'unit.baht'         => '฿',
            'unit.hours'        => 'h',
            'unit.minutes'      => 'min',
            'unit.days'         => 'days',
            'unit.percent'      => '%',
            'unit.orders'       => 'orders',
            'unit.vehicles'     => 'vehicles',
            'unit.carriers'     => 'carriers',
            'unit.km_per_litre' => 'km/L',
            'unit.baht_per_km'  => '฿/km',

            'export.report'        => 'Report',
            'export.company'       => 'Company',
            'export.date_range'    => 'Date range',
            'export.exported_at'   => 'Exported at',
            'export.total'         => 'Total',
            'export.subtotal'      => 'Total :group',
            'export.rows'          => ':count rows',
            'export.page'          => 'Page :page of :pages',
            'export.ready_subject' => 'Report file ready to download',
            'export.ready_message' => ':report (:format) is ready. The download link works until :expires',
            'export.failed_subject'=> 'Report export failed',
            'export.failed_message'=> 'Exporting :report failed. Please try again',

            'error.date_range_required' => 'Choose a date range',
            'error.date_range_invalid'  => 'Invalid date range: the start must not be after the end',
            'error.date_range_too_long' => 'The date range is too long: at most :years years',
            'error.row_cap'             => 'This report has :count rows, over the :cap row limit. Shorten the date range or add filters',
            'error.pdf_row_cap'         => 'PDF exports hold at most :cap rows (this report has :count). Export to Excel or shorten the date range',
            'error.unknown_template'    => 'Report not found',
            'error.template_unavailable'=> 'This report is not available yet',
            'error.unknown_format'      => 'Unsupported file format',
            'error.export_expired'      => 'The download link has expired. Please export again',
        ],
    ];

    /**
     * Status labels: the same words as the console's shared status badge (`ember-ui.status.*`).
     */
    public const STATUSES = [
        'th' => [
            'created'          => 'สร้างแล้ว',
            'ready'            => 'พร้อม',
            'dispatched'       => 'จ่ายงานแล้ว',
            'started'          => 'เริ่มแล้ว',
            'enroute'          => 'กำลังเดินทาง',
            'driver_enroute'   => 'คนขับกำลังไป',
            'arrived'          => 'มาถึงแล้ว',
            'delivered'        => 'ส่งถึงแล้ว',
            'completed'        => 'เสร็จสิ้น',
            'finished'         => 'เสร็จสิ้น',
            'canceled'         => 'ยกเลิกแล้ว',
            'cancelled'        => 'ยกเลิกแล้ว',
            'failed'           => 'ล้มเหลว',
            'pending'          => 'รอดำเนินการ',
            'assigned'         => 'มอบหมายแล้ว',
            'active'           => 'ใช้งาน',
            'open'             => 'เปิด',
            'closed'           => 'ปิดแล้ว',
            'in_progress'      => 'กำลังดำเนินการ',
            'scheduled'        => 'กำหนดการแล้ว',
            'approved'         => 'อนุมัติแล้ว',
            'passed'           => 'ผ่าน',
            'pass'             => 'ผ่าน',
            'fail'             => 'ไม่ผ่าน',
        ],
        'en' => [],
    ];

    public static function locale(?string $locale = null): string
    {
        $locale = strtolower(substr($locale ?: (string) (function_exists('config') ? config('fleetops.server_text_locale', 'th') : 'th'), 0, 2));

        return isset(self::TEXTS[$locale]) ? $locale : 'en';
    }

    public static function get(string $key, array $replace = [], ?string $locale = null): string
    {
        $locale = static::locale($locale);
        $text   = self::TEXTS[$locale][$key] ?? self::TEXTS['en'][$key] ?? $key;

        // strtr takes the longest name first: ":pages" is not ":page" followed by an s.
        $pairs = [];
        foreach ($replace as $name => $value) {
            $pairs[':' . $name] = (string) $value;
        }

        return strtr($text, $pairs);
    }

    public static function has(string $key, ?string $locale = null): bool
    {
        return isset(self::TEXTS[static::locale($locale)][$key]) || isset(self::TEXTS['en'][$key]);
    }

    /**
     * The label of a status value; unknown values are humanized (`in_transit` → `In transit`).
     */
    public static function status(?string $status, ?string $locale = null): string
    {
        if ($status === null || $status === '') {
            return self::get('none', [], $locale);
        }

        $key    = strtolower(str_replace([' ', '-'], '_', trim($status)));
        $locale = static::locale($locale);

        return self::STATUSES[$locale][$key] ?? ucfirst(str_replace('_', ' ', $key));
    }
}
