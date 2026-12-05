import { vector } from '../host/system.js';
export { ASTER_DYNAMICS, dynamicsTuning } from '../vehicle/dynamics-tuning.js';

export const VEHICLE_DYNAMICS_TIERS = Object.freeze(['minimal', 'low', 'medium', 'high']);
export const VEHICLE_DYNAMICS_STEP = 1 / 120;
export const WHEEL_NAMES = Object.freeze(['FL', 'FR', 'RL', 'RR']);
export const DEFAULT_DISTANCE_LOD = Object.freeze([25, 60, 130]);

// Static friction hold: engage below ENTER, release above EXIT (m/s of contact-patch speed), ignore pedals below MIN_BRAKE of
// the brake force, and set the stiffness of the bristle anchor as the natural frequency (rad/s) of one wheel's share of the mass.
export const HOLD_ENTER_MPS = 0.2;
export const HOLD_EXIT_MPS = 0.6;
export const HOLD_MIN_BRAKE = 0.02;
export const HOLD_OMEGA = 14;

export const TIER_INTERVAL = Object.freeze({ high: 1, medium: 2, low: 4 });

export function validateTier(value) {
  const tier = typeof value === 'string' ? value.toLowerCase() : value;
  if (!VEHICLE_DYNAMICS_TIERS.includes(tier)) throw new RangeError(`Unknown vehicle dynamics tier: ${value}`);
  return tier;
}

export function distanceBands(value) {
  const bands = vector(value, 'LOD distances');
  if (!(bands[0] > 0 && bands[0] < bands[1] && bands[1] < bands[2])) throw new RangeError('LOD distances must be positive and increasing');
  return bands;
}
