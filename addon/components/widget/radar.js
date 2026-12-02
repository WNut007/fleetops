import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { inject as service } from '@ember/service';
import { getOwner } from '@ember/application';
import { task } from 'ember-concurrency';
import config from '../../config/environment';

/**
 * "Radar · 3 overdue": the dashboard tile that links to the page.
 */
export default class WidgetRadarComponent extends Component {
    @service fetch;

    @tracked summary = null;
    @tracked error = null;

    constructor() {
        super(...arguments);
        this.load.perform();
    }

    get stats() {
        return this.summary?.summary ?? { open: 0, overdue: 0, snoozed: 0, critical: 0 };
    }

    get radarRoute() {
        // Dashboard widgets render under the host owner, outside the engine's routing context.
        return getOwner(this).mountPoint ? 'management.index' : `${config.mountedEngineRoutePrefix}.management.index`;
    }

    /** Colour of the small icon tile (the card itself stays plain): overdue/critical = over, open = accent, none = complete. */
    get iconTone() {
        if (this.stats.critical > 0 || this.stats.overdue > 0) {
            return 'over';
        }

        return this.stats.open > 0 ? 'accent' : 'complete';
    }

    @task({ restartable: true }) *load() {
        this.error = null;
        try {
            this.summary = yield this.fetch.get('fleet-ops/radar/summary');
        } catch (err) {
            this.error = err?.message ?? 'Failed to load';
        }
    }
}
