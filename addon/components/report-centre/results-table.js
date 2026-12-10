import Component from '@glimmer/component';

/**
 * The page of results as table lines: a group header before each group's first row on the page, the
 * group's subtotal after its last row on the page (subtotals cover the whole group, not just the
 * page), then the totals row for every row of the range.
 */
export default class ReportCentreResultsTableComponent extends Component {
    get groupIndex() {
        const index = new Map();
        for (const group of this.args.groups ?? []) {
            index.set(this.groupKey(group.value), group);
        }

        return index;
    }

    get lines() {
        const rows = this.args.rows ?? [];
        const grouped = Boolean(this.args.grouping);
        const lines = [];
        let current;

        rows.forEach((row, i) => {
            const key = this.groupKey(row.group);
            if (grouped && (i === 0 || key !== current)) {
                const group = this.groupIndex.get(key);
                lines.push({ type: 'group', key: `g-${key}`, label: group?.label ?? row.group ?? '—', count: group?.count ?? 0 });
                current = key;
            }

            lines.push({ type: 'row', key: `r-${row.id}-${i}`, row });

            const next = rows[i + 1];
            if (grouped && (!next || this.groupKey(next.group) !== key)) {
                const group = this.groupIndex.get(key);
                lines.push({ type: 'subtotal', key: `s-${key}`, label: group?.label, count: group?.count ?? 0, display: group?.totals?.display ?? {} });
            }
        });

        return lines;
    }

    get colspan() {
        return Math.max(1, (this.args.columns ?? []).length);
    }

    get isEmpty() {
        return !this.args.loading && (this.args.rows ?? []).length === 0;
    }

    groupKey(value) {
        return value === null || value === undefined ? '__null' : String(value);
    }
}
