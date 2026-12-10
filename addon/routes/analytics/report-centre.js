import Route from '@ember/routing/route';
import { inject as service } from '@ember/service';

/**
 * Report centre: the catalogue of standard reports, the user's saved reports and presets.
 */
export default class AnalyticsReportCentreRoute extends Route {
    @service reportCentre;

    model() {
        return this.reportCentre.catalogue();
    }
}
