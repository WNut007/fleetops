import Route from '@ember/routing/route';
import { inject as service } from '@ember/service';

/** A standard report: its definition (columns, filters with options, groupings, KPIs). */
export default class AnalyticsReportCentreTemplateRoute extends Route {
    @service reportCentre;

    async model({ key }) {
        const definition = await this.reportCentre.definition(key);

        return { key, definition, catalogue: this.modelFor('analytics.report-centre') };
    }
}
