import Route from '@ember/routing/route';
import { inject as service } from '@ember/service';

/** Opens the first available standard report. */
export default class AnalyticsReportCentreIndexRoute extends Route {
    @service hostRouter;

    redirect() {
        const catalogue = this.modelFor('analytics.report-centre');
        const first = (catalogue?.groups ?? []).flatMap((group) => group.reports).find((report) => report.available);
        if (first) {
            this.hostRouter.transitionTo('console.fleet-ops.analytics.report-centre.template', first.key);
        }
    }
}
