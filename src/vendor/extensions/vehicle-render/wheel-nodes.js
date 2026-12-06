import { WHEEL_NAMES } from '../vehicle-dynamics/index.js';

/** The node names every car's wheel hierarchy uses (steering knuckle, spinning wheel, tyre mesh) for each wheel label. */
export const WHEEL_NODES = WHEEL_NAMES.flatMap(label => [`Steer_${label}`, `Wheel_${label}`, `Tire_${label}`]);
export { WHEEL_NAMES };
