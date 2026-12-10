import Route from '@ember/routing/route';

/** A saved builder report, run under the report centre's date-range rule. */
export default class AnalyticsReportCentreSavedRoute extends Route {
    model({ id }) {
        const catalogue = this.modelFor('analytics.report-centre');
        const report = (catalogue?.saved ?? []).find((saved) => saved.id === id || saved.uuid === id);

        return { id, report, catalogue };
    }
}
