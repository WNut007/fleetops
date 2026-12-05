import { module, test } from 'qunit';
import { vehicleHasDriver, vehicleIsAvailable, driverHasVehicle, driverIsAvailable } from '@fleetbase/fleetops-engine/components/orchestrator/resource-panel';

module('Unit | Orchestrator | resource panel chip rules', function () {
    test('vehicles: ว่าง = status available; ไม่มีคนขับ = no driver id/name', function (assert) {
        assert.true(vehicleIsAvailable({ status: 'available' }));
        assert.true(vehicleIsAvailable({ status: 'Available' }));
        assert.false(vehicleIsAvailable({ status: 'in_service' }));
        assert.false(vehicleHasDriver({}));
        assert.true(vehicleHasDriver({ driver_name: 'Somchai' }));
        assert.true(vehicleHasDriver({ belongsTo: () => ({ id: () => 'driver_1' }) }), 'reads the relationship id without loading it');
        assert.false(vehicleHasDriver({ belongsTo: () => ({ id: () => null }) }));
    });

    test('drivers: ว่าง = no current job and not inactive; ไม่มีรถ = no vehicle', function (assert) {
        assert.true(driverIsAvailable({ status: 'active' }));
        assert.false(driverIsAvailable({ status: 'active', current_job_uuid: 'x' }));
        assert.false(driverIsAvailable({ status: 'inactive' }));
        assert.false(driverHasVehicle({}));
        assert.true(driverHasVehicle({ vehicle_uuid: 'v' }));
        assert.true(driverHasVehicle({ vehicle_name: 'Truck 1' }));
    });
});
