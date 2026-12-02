/**
 * Live state of a vehicle, one rule for the map card and the vehicle table:
 *   offline - the vehicle (its device) is not reporting
 *   moving  - online and at least MOVING_SPEED_KMH
 *   parked  - online and slower than that
 */
export const MOVING_SPEED_KMH = 5;

export default function vehicleMotionState(vehicle) {
    if (!vehicle?.online) {
        return 'offline';
    }
    const speed = Number(vehicle.speed);
    return Number.isFinite(speed) && speed >= MOVING_SPEED_KMH ? 'moving' : 'parked';
}
