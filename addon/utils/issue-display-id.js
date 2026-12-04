/**
 * A readable issue number for tables (part 9a.3): the real issue_id when the record has one, else an interim
 * "ISS-" + the first 6 characters of the public id (issue_ilv9uqk8ot → ISS-ILV9UQ). issues.issue_id is never generated
 * today; a real ISS-0001 sequence needs a server change + backfill (DB change, waiting for approval).
 */
export default function issueDisplayId(publicId, issue) {
    const own = issue?.issue_id ?? (typeof issue?.get === 'function' ? issue.get('issue_id') : undefined);
    if (own) return String(own);
    if (!publicId) return null;
    const raw = String(publicId).replace(/^issue_/i, '');
    return raw ? `ISS-${raw.slice(0, 6).toUpperCase()}` : null;
}
