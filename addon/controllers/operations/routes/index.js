import Controller from '@ember/controller';
import { inject as service } from '@ember/service';
import { action } from '@ember/object';

/** /fleet-ops/routes: the unfinished route planner page (Part 10) — links to where routes are planned today. */
export default class OperationsRoutesIndexController extends Controller {
    @service hostRouter;

    @action openOrchestrator() {
        return this.hostRouter.transitionTo('console.fleet-ops.operations.orchestrator');
    }

    @action openOrders() {
        return this.hostRouter.transitionTo('console.fleet-ops.operations.orders.index');
    }
}
