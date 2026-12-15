import { BANGKOK, bareName } from '../services/thai-address';

/**
 * Thai address quick entry, ported from ShipCode QMS (wwwroot/js/th-address.js): จังหวัด, รหัสไปรษณีย์, อำเภอ / เขต and
 * ตำบล / แขวง fill each other in. Rows are { p, pe, d, s, z, lat, lng }; values are { province, post, district, sub }.
 */
export const KINDS = ['province', 'post', 'district', 'sub'];

const isBkk = (p) => p === BANGKOK;
const norm = (s) => bareNameOrText(s).toLowerCase();
const subLabel = (r) => (isBkk(r.p) ? 'แขวง' : 'ต.') + r.s;
const distLabel = (r) => (isBkk(r.p) ? 'เขต' : 'อ.') + r.d;
const provLabel = (r) => (isBkk(r.p) ? r.p : `จ.${r.p}`);

/** What is typed, without a leading จ. / อำเภอ / แขวง … ("กรุงเทพ" stays as typed so it can still be searched). */
function bareNameOrText(value) {
    return String(value ?? '')
        .trim()
        .replace(/^(จ\.|จังหวัด|อ\.|อำเภอ|เขต|ต\.|ตำบล|แขวง)\s*/, '');
}

function uniq(list, key) {
    const seen = new Set();
    return list.filter((item) => {
        const k = key(item);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

/** Values as compared with the dataset: names without their prefix. */
export function plainValues(values) {
    return { province: bareName(values.province), post: String(values.post ?? '').trim(), district: bareName(values.district), sub: bareName(values.sub) };
}

/** Empty, or 5 digits. */
export function isPostcodeValid(value) {
    const code = String(value ?? '').trim();
    return code === '' || /^\d{5}$/.test(code);
}

/** The list under a box: [{ row, text, sub }]. `text` is what is typed in that box. */
export function suggestions(rows, kind, text, current) {
    const values = plainValues(current);
    const q = norm(text);
    const has = (s) => !q || s.toLowerCase().includes(q);
    const starts = (s) => s.toLowerCase().startsWith(q);
    const rank = (a, b, f) => starts(f(b)) - starts(f(a)) || f(a).localeCompare(f(b), 'th');
    // rows that agree with the other boxes
    const context = () =>
        rows.filter(
            (r) => (!values.province || r.p === values.province) && (values.post.length < 5 || r.z === values.post) && (!values.district || kind === 'district' || r.d === values.district)
        );

    if (kind === 'province') {
        return uniq(
            rows.filter((r) => has(r.p) || r.pe.toLowerCase().includes(q)),
            (r) => r.p
        )
            .sort((a, b) => rank(a, b, (r) => r.p))
            .slice(0, 12)
            .map((r) => ({ row: { p: r.p }, text: r.p, sub: r.pe }));
    }
    if (kind === 'district') {
        let base = context().filter((r) => has(r.d));
        if (!base.length) base = rows.filter((r) => has(r.d));
        return uniq(base, (r) => `${r.p}|${r.d}`)
            .sort((a, b) => rank(a, b, (r) => r.d))
            .slice(0, 12)
            .map((r) => {
                const zips = [...new Set(rows.filter((x) => x.p === r.p && x.d === r.d).map((x) => x.z))];
                const only = zips.length === 1 ? zips[0] : undefined;
                return { row: { p: r.p, d: r.d, z: only }, text: distLabel(r), sub: provLabel(r) + (only ? ` · ${only}` : '') };
            });
    }
    if (kind === 'sub') {
        let base = context().filter((r) => has(r.s));
        if (!base.length && q) base = rows.filter((r) => has(r.s));
        return base
            .sort((a, b) => rank(a, b, (r) => r.s))
            .slice(0, 12)
            .map((r) => ({ row: r, text: subLabel(r), sub: `${distLabel(r)} · ${provLabel(r)} · ${r.z}` }));
    }
    const digits = q.replace(/\D/g, '');
    if (!digits) return [];
    let base = rows.filter((r) => r.z.startsWith(digits) && (!values.province || r.p === values.province));
    if (!base.length) base = rows.filter((r) => r.z.startsWith(digits));
    return base
        .sort((a, b) => a.z.localeCompare(b.z) || a.d.localeCompare(b.d, 'th') || a.s.localeCompare(b.s, 'th'))
        .slice(0, 14)
        .map((r) => ({ row: r, text: r.z, sub: `${subLabel(r)} · ${distLabel(r)} · ${provLabel(r)}` }));
}

/** The values after choosing a row. Higher levels that disagree are replaced, lower levels that no longer fit cleared. */
export function fill(rows, current, row, from) {
    const v = plainValues(current);
    if (row.p && v.province !== row.p) {
        v.province = row.p;
        if (!row.d) {
            v.district = '';
            v.sub = '';
        }
    }
    if (row.d && v.district !== row.d) {
        v.district = row.d;
        if (!row.s) v.sub = '';
    }
    if (row.s) v.sub = row.s;
    if (row.z) v.post = row.z;
    else if (from !== 'post' && v.post && !rows.some((x) => x.z === v.post && x.p === v.province && (!v.district || x.d === v.district))) v.post = '';

    // a single candidate left below: fill it too
    const left = rows.filter((x) => x.p === v.province && (!v.district || x.d === v.district) && (!v.post || x.z === v.post));
    if (left.length && !v.district && new Set(left.map((x) => x.d)).size === 1) v.district = left[0].d;
    if (left.length === 1) {
        v.sub = left[0].s;
        v.post = left[0].z;
    } else if (!v.post && left.length && new Set(left.map((x) => x.z)).size === 1) {
        v.post = left[0].z;
    }
    return v;
}

/**
 * A full postcode just typed: { values, done } when it decides something, else null. `done` closes the list (one place or
 * one district behind it); several districts of one province fill the province and leave the list open.
 */
export function fillFromPostcode(rows, current, code) {
    const hits = rows.filter((r) => r.z === code);
    if (!hits.length) return null;
    if (hits.length === 1) return { values: fill(rows, current, hits[0], 'post'), done: true };
    if (new Set(hits.map((r) => `${r.p}|${r.d}`)).size === 1) return { values: fill(rows, current, { p: hits[0].p, d: hits[0].d, z: code }, 'post'), done: true };
    if (new Set(hits.map((r) => r.p)).size === 1 && plainValues(current).province !== hits[0].p) {
        return { values: { ...plainValues(current), province: hits[0].p, district: '', sub: '', post: code }, done: false };
    }
    return null;
}
