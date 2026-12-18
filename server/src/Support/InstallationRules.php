<?php

namespace Fleetbase\FleetOps\Support;

use Fleetbase\FleetOps\Flow\Activity;
use Fleetbase\FleetOps\Models\InstallationJob;
use Fleetbase\FleetOps\Models\Proof;

/**
 * What a flow activity can ask for beyond proof of delivery, checked by
 * OrderConfig::authorizeTransition() next to `require_pod`:
 *
 * - `require_photos: {stage, min}`  photos of that stage taken for the stop's installation job
 * - `require_crew: true`            at least one crew member ticked as present
 * - `require_fields: [...]`         `reason_code`, `note` or `accepted_by_name` sent with the step
 */
class InstallationRules
{
    public const MESSAGES = [
        'en' => [
            'job_missing'      => 'This stop has no installation job.',
            'photos_before'    => 'At least :min photo(s) before installation are required (:have so far).',
            'photos_during'    => 'At least :min photo(s) during installation are required (:have so far).',
            'photos_after'     => 'At least :min photo(s) after installation are required (:have so far).',
            'photos_problem'   => 'At least :min photo(s) of the problem are required (:have so far).',
            'crew'             => 'Tick at least 1 crew member who came today.',
            'reason_code'      => 'Choose why the installation failed.',
            'note_for_other'   => 'Describe the reason.',
            'note'             => 'Describe what the customer remarked on.',
            'accepted_by_name' => 'Enter the name of the person who accepted the work.',
            'signature'        => 'The customer\'s signature is required.',
        ],
        'th' => [
            'job_missing'      => 'จุดส่งนี้ไม่มีงานติดตั้ง',
            'photos_before'    => 'ต้องถ่ายรูปก่อนติดตั้งอย่างน้อย :min รูป (มีแล้ว :have รูป)',
            'photos_during'    => 'ต้องถ่ายรูประหว่างติดตั้งอย่างน้อย :min รูป (มีแล้ว :have รูป)',
            'photos_after'     => 'ต้องถ่ายรูปหลังติดตั้งอย่างน้อย :min รูป (มีแล้ว :have รูป)',
            'photos_problem'   => 'ต้องถ่ายรูปจุดที่มีปัญหาอย่างน้อย :min รูป (มีแล้ว :have รูป)',
            'crew'             => 'ต้องติ๊กชื่อทีมที่มาวันนี้อย่างน้อย 1 คน',
            'reason_code'      => 'กรุณาเลือกเหตุผลที่ติดตั้งไม่สำเร็จ',
            'note_for_other'   => 'กรุณาระบุรายละเอียดเหตุผล',
            'note'             => 'กรุณาระบุข้อสังเกตของลูกค้า',
            'accepted_by_name' => 'กรุณาพิมพ์ชื่อผู้ตรวจรับ',
            'signature'        => 'ต้องมีลายเซ็นของลูกค้า',
        ],
    ];

    /** Whether the activity asks for anything only an installation job can answer. */
    public static function appliesTo(Activity $activity): bool
    {
        return !empty($activity->get('require_photos')) || Utils::isTrue($activity->get('require_crew')) || !empty($activity->get('require_fields'));
    }

    /** Whether any step of a flow asks for it. */
    public static function flowHasSteps(?array $flow): bool
    {
        foreach ($flow ?? [] as $activity) {
            if (is_array($activity) && (!empty($activity['require_photos']) || !empty($activity['require_crew']) || !empty($activity['require_fields']))) {
                return true;
            }
        }

        return false;
    }

    /**
     * Why the step can't be taken yet: [message key, replacements], or null.
     *
     * @param array $input `reason_code`, `note`, `accepted_by_name` as sent with the step
     */
    public static function refusal(Activity $activity, ?InstallationJob $job, array $input = [], ?Proof $proof = null): ?array
    {
        if (!static::appliesTo($activity)) {
            return null;
        }

        if (!$job) {
            return ['job_missing', []];
        }

        $photos = $activity->get('require_photos');
        $stage  = data_get($photos, 'stage');
        $min    = (int) data_get($photos, 'min', 0);
        if ($stage && $min > 0) {
            $have = Installations::photoCounts($job)[$stage] ?? 0;
            if ($have < $min) {
                return ['photos_' . $stage, ['min' => $min, 'have' => $have]];
            }
        }

        if (Utils::isTrue($activity->get('require_crew')) && !$job->crew()->where('present', true)->exists()) {
            return ['crew', []];
        }

        foreach ((array) $activity->get('require_fields', []) as $field) {
            $value = static::text($input[$field] ?? null);
            if ($value === null || ($field === 'reason_code' && !in_array($value, InstallationJob::FAILED_REASONS, true))) {
                return [$field, []];
            }
            if ($field === 'reason_code' && $value === 'other' && static::text($input['note'] ?? null) === null) {
                return ['note_for_other', []];
            }
        }

        if (Utils::isTrue($activity->get('require_pod')) && $activity->get('pod_method') === 'signature' && $proof?->file?->type !== 'signature') {
            return ['signature', []];
        }

        return null;
    }

    public static function message(array $refusal, string $locale): string
    {
        [$key, $replace] = $refusal;
        $text            = static::MESSAGES[$locale][$key] ?? static::MESSAGES['en'][$key] ?? $key;
        foreach ($replace as $name => $value) {
            $text = str_replace(':' . $name, (string) $value, $text);
        }

        return $text;
    }

    /** Trimmed text, or null when there is none. */
    public static function text(mixed $value): ?string
    {
        return is_string($value) && trim($value) !== '' ? trim($value) : null;
    }
}
