import { helper } from '@ember/component/helper';
import { htmlSafe } from '@ember/template';

const cssString = (value) => `"${String(value ?? '').replace(/["\\]/g, '')}"`;

/**
 * The scheduler's resource column header ("คนขับ … งาน/วัน") is drawn by CSS on the calendar's own sidebar; this builds
 * the custom properties from already translated text, so it follows the page language like {{t}} does.
 *
 *   style={{scheduler-header-style (t "scheduler.resource-header") (t "scheduler.resource-header-unit")}}
 */
export function schedulerHeaderStyle([title, unit]) {
    return htmlSafe(`--sc-res-head: ${cssString(title)}; --sc-res-head-end: ${cssString(unit)};`);
}

export default helper(schedulerHeaderStyle);
