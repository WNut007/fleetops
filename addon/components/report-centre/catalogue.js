import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';

/**
 * Left catalogue: search, the standard reports by group (coming-soon ones greyed with "เร็วๆ นี้"),
 * then "ของฉัน": saved reports with their count and "+ สร้างรายงานเอง" (the builder).
 */
export default class ReportCentreCatalogueComponent extends Component {
    @tracked query = '';

    /** Saved reports listed under "ของฉัน" (the full list is the builder's report list). */
    static SAVED_SHOWN = 5;

    get groups() {
        const query = this.query.trim().toLowerCase();
        const groups = this.args.catalogue?.groups ?? [];
        if (!query) {
            return groups;
        }

        return groups
            .map((group) => ({
                ...group,
                reports: group.reports.filter((report) => `${report.title} ${report.description ?? ''} ${group.label}`.toLowerCase().includes(query)),
            }))
            .filter((group) => group.reports.length > 0);
    }

    get savedAll() {
        return this.args.catalogue?.saved ?? [];
    }

    get savedCount() {
        return this.savedAll.length;
    }

    get saved() {
        const query = this.query.trim().toLowerCase();
        const saved = query
            ? this.savedAll.filter((report) =>
                  String(report.title ?? '')
                      .toLowerCase()
                      .includes(query)
              )
            : this.savedAll;

        return saved.slice(0, ReportCentreCatalogueComponent.SAVED_SHOWN);
    }

    @action search(event) {
        this.query = event.target.value;
    }
}
