import { helper } from '@ember/component/helper';

const CAR_TYPES = ['car', 'sedan', 'suv', 'taxi', 'hatchback', 'coupe', 'wagon', 'pickup'];

/**
 * Phosphor icon for a vehicle's type, for the small vehicle-type tile used where there is no real photo
 * (cc-review-1 §1: no placeholder photos in lists). Car-like types -> "car", everything else -> "truck".
 *
 *   {{vehicle-type-icon vehicle.type}} -> "car" | "truck"
 */
export function vehicleTypeIcon([type]) {
    const value = String(type ?? '').toLowerCase();
    return CAR_TYPES.some((car) => value.includes(car)) ? 'car' : 'truck';
}

export default helper(vehicleTypeIcon);
