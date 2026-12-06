/**
 * Radar texts in the user's language (9b-2). The server builds English sentences; it also sends the facts behind
 * them (rule, count, subject label, decision key, action). Where a translation exists for those facts, the text is
 * built here; otherwise the server's English is shown unchanged (no invented text).
 */

/** Rules whose server title is exactly "<subject label> + a fixed phrase" (RadarRules::item). */
const SUBJECT_TITLE_RULES = ['driver_without_vehicle', 'vehicle_without_driver', 'vehicle_without_device', 'vehicle_inspection_failed', 'device_unattached'];

/** Pill counts the server summary line lists, in its order (RadarBriefing::summaryLine). */
const SUMMARY_PILLS = ['overdue', 'due_week', 'unassigned', 'issues', 'inspections'];

/** Phosphor icons for the 8 health categories (radar.png). */
export const CATEGORY_ICONS = {
    maintenance: 'wrench',
    inspections: 'clipboard-text',
    staffing: 'users',
    compliance: 'shield-check',
    fuel: 'gas-pump',
    parts: 'gear',
    connectivity: 'cell-signal-high',
    issues: 'warning-circle',
};

function has(intl, key) {
    return Boolean(intl?.exists?.(key));
}

export function categoryLabel(intl, category) {
    const key = `radar.categories.${category?.key}`;
    return has(intl, key) ? intl.t(key) : (category?.label ?? '');
}

/** One gap: "ไม่ผ่าน 1" / "คนขับยังไม่มีรถ 7"; falls back to the server label ("1 failed, no follow-up"). */
export function gapText(intl, gap) {
    const key = `radar.gaps.${gap?.rule}`;
    return has(intl, key) ? intl.t(key, { count: gap.count ?? 0 }) : (gap?.label ?? '');
}

export function categoryNote(intl, category) {
    return (category?.gaps ?? []).map((gap) => gapText(intl, gap)).join(' · ');
}

export function itemTitle(intl, item) {
    const key = `radar.titles.${item?.rule}`;
    const name = item?.subject?.label;
    if (name && SUBJECT_TITLE_RULES.includes(item?.rule) && has(intl, key)) {
        return intl.t(key, { name });
    }
    return item?.title ?? '';
}

/** "inspection_follow_up:SUB-1" → "inspection_follow_up" */
export function decisionKind(decision) {
    return String(decision?.key ?? '').split(':')[0];
}

/**
 * Decision title / description by kind and confirm action, e.g. create_work_order_from_inspection →
 * "เปิดใบสั่งซ่อมให้ Toyota Hilux Revo #001". Kinds with two subjects (assign_vehicle) keep the server text.
 */
export function decisionTitle(intl, decision) {
    const name = decision?.subject?.label;
    const key = `radar.decision-titles.${decision?.confirm?.action}`;
    if (name && decisionKind(decision) !== 'assign_vehicle' && has(intl, key)) {
        return intl.t(key, { name });
    }
    return decision?.title ?? '';
}

export function decisionDescription(intl, decision) {
    const key = `radar.decision-descriptions.${decision?.confirm?.action}`;
    if (decisionKind(decision) !== 'assign_vehicle' && has(intl, key)) {
        return intl.t(key);
    }
    return null;
}

export function actionLabel(intl, call) {
    const key = `radar.decision-actions.${call?.action}`;
    return has(intl, key) ? intl.t(key) : (call?.label ?? '');
}

/** "ยังไม่มอบหมาย 7 · ปัญหาเปิด 3 · ตรวจสภาพ 1" from the counts the server's summary line uses. */
export function summaryLine(intl, counts, fallback) {
    if (!counts || !has(intl, 'radar.summary-parts.overdue')) return fallback ?? '';
    const parts = SUMMARY_PILLS.filter((pill) => (counts[pill] ?? 0) > 0).map((pill) => intl.t(`radar.summary-parts.${pill}`, { count: counts[pill] }));
    return parts.length ? parts.join(' · ') : intl.t('radar.summary-parts.nothing');
}
