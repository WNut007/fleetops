<?php

namespace Fleetbase\FleetOps\Support;

/**
 * Text the server writes itself: stored records (written once, in one language) and console error
 * messages.
 * The language is config('fleetops.server_text_locale'); unknown keys fall back to English.
 */
class ServerText
{
    private const TEXTS = [
        'en' => [
            'inspection.failed_title'  => 'Failed inspection: :subject',
            'inspection.failed_report' => 'Failed items: :items',
            'inspection.failed_empty'  => 'Inspection failed.',
            'device.already_attached'      => 'Device is already attached to :target. Detach it before attaching it elsewhere.',
            'device.another_asset'         => 'another asset',
            'trailer.already_attached'     => 'Trailer is already attached to another vehicle. Detach it before moving.',
            'geofence.arrived'             => 'Driver entered destination geofence ":name".',
            'orchestrator.depot_not_found'  => 'The depot must be one of your organisation\'s places.',
            'orchestrator.reason.unroutable'      => 'No road route to or from a stop (the point is off the road network).',
            'orchestrator.reason.no_coordinates'  => 'A stop has no valid coordinates.',
            'orchestrator.reason.capacity'        => 'Too heavy or too large for every vehicle.',
            'orchestrator.reason.skills'          => 'No vehicle has the required skills.',
            'orchestrator.reason.driving_limit'   => 'The trip needs more driving than the daily limit (:hours h).',
            'orchestrator.reason.driving_rest'    => 'With the required rests, the route no longer fits in the working day.',
            'orchestrator.reason.time_window'     => 'Its time window is outside every vehicle\'s working hours.',
            'orchestrator.reason.no_vehicle_time' => 'No vehicle had capacity or working time left for it.',
            'orchestrator.reason.no_vehicle'      => 'No vehicle is available on the plan date.',
        ],
        'th' => [
            'inspection.failed_title'  => 'ตรวจสภาพไม่ผ่าน: :subject',
            'inspection.failed_report' => 'รายการที่ไม่ผ่าน: :items',
            'inspection.failed_empty'  => 'ตรวจสภาพไม่ผ่าน',
            'device.already_attached'      => 'อุปกรณ์นี้ติดตั้งอยู่กับ :target แล้ว ถอดออกก่อนจึงจะติดตั้งกับทรัพย์สินอื่นได้',
            'device.another_asset'         => 'ทรัพย์สินอื่น',
            'trailer.already_attached'     => 'หางพ่วงนี้ต่ออยู่กับรถคันอื่นแล้ว ถอดออกก่อนจึงจะย้ายได้',
            'geofence.arrived'             => 'คนขับเข้าเขตจุดหมาย ":name" แล้ว',
            'orchestrator.depot_not_found'  => 'คลังต้องเป็นสถานที่ขององค์กรนี้',
            'orchestrator.reason.unroutable'      => 'ไม่มีเส้นทางถนนไปหรือกลับจากจุดส่ง (จุดอยู่นอกโครงข่ายถนน)',
            'orchestrator.reason.no_coordinates'  => 'จุดส่งไม่มีพิกัดที่ใช้ได้',
            'orchestrator.reason.capacity'        => 'หนักหรือใหญ่เกินรถทุกคัน',
            'orchestrator.reason.skills'          => 'ไม่มีรถที่มีคุณสมบัติที่ต้องการ',
            'orchestrator.reason.driving_limit'   => 'ต้องขับนานกว่าเวลาขับสูงสุดต่อวัน (:hours ชม.)',
            'orchestrator.reason.driving_rest'    => 'เมื่อรวมเวลาพักตามกำหนดแล้ว เส้นทางเกินเวลาทำงานของวัน',
            'orchestrator.reason.time_window'     => 'ช่วงเวลาส่งอยู่นอกเวลาทำงานของรถทุกคัน',
            'orchestrator.reason.no_vehicle_time' => 'ไม่มีรถที่ยังเหลือที่ว่างหรือเวลาทำงานพอ',
            'orchestrator.reason.no_vehicle'      => 'ไม่มีรถพร้อมใช้ในวันที่วางแผน',
        ],
    ];

    public static function get(string $key, array $replace = [], ?string $locale = null): string
    {
        $locale = strtolower(substr($locale ?? (string) config('fleetops.server_text_locale', 'en'), 0, 2));
        $text   = self::TEXTS[$locale][$key] ?? self::TEXTS['en'][$key] ?? $key;

        foreach ($replace as $name => $value) {
            $text = str_replace(':' . $name, (string) $value, $text);
        }

        return $text;
    }
}
