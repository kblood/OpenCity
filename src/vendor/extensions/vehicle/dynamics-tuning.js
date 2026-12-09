import { finite, positive, vector } from '../host/system.js';

export const VEHICLE_REVERSE_LIMIT_MPS = 12;

const TIRE_DAMAGE = Object.freeze({
  punctureAmount: 0.25, rimAmount: 0.9,
  deflateSeconds: 4, flatDriveSeconds: 12, wearSpeedMps: 2,
  impactSpeedMps: 0, impactRadiusScale: 1.75,
  minimalPullPerM: 0.009,
  flat: Object.freeze({ radiusScale: 0.78, grip: 0.26, longitudinalStiffness: 0.38, corneringStiffness: 0.32,
    extraRollingN: 570, minimalSpeedLimitMps: 18 }),
  rim: Object.freeze({ radiusScale: 0.61, grip: 0.08, longitudinalStiffness: 0.13, corneringStiffness: 0.12,
    extraRollingN: 1040, minimalSpeedLimitMps: 9 }),
});

export const ASTER_DYNAMICS = Object.freeze({
  massKg: 1530, wheelbaseM: 2.82, trackM: 1.834, radiusM: 0.34,
  centerM: Object.freeze([0, 0.66, 0]),
  chassisSizeM: Object.freeze([1.98, 1.03, 4.56]),
  chassisOffsetM: Object.freeze([0, 0.86, 0]),
  // Collider shape as fractions: the upper box starts chassisClearance * height above the chassis
  // bottom; the belly box is chassisBelly * height tall and chassisBellyLength * wheelbase long.
  chassisClearance: 0.55, chassisBelly: 0.24, chassisBellyLength: 0.5,
  restM: 0.26, compressionM: 0.17, droopM: 0.16,
  springNPerM: 34000, damperNsPerM: 4500, antiRollNPerM: 7800,
  grip: 1.02, longitudinalStiffnessN: 54000, corneringStiffnessN: 33000,
  wheelInertia: 1.25, brakeN: 5400, handbrakeN: 6200, rollingN: 26,
  handbrakeGrip: 0.56, staticGripScale: 1.1, maxSteerRad: 0.48,
  drag: 0.45, downforce: 0,
  // Share of drive torque at the rear axle: 0 front-wheel drive, 1 rear-wheel drive.
  rearDrive: 0,
  finalDrive: 3.62, reverseRatio: 2.85, efficiency: 0.87,
  reverseLimitMps: VEHICLE_REVERSE_LIMIT_MPS,
  ratios: Object.freeze([3.48, 2.08, 1.43, 1.08, 0.82]),
  torqueCurve: Object.freeze([[800, 142], [1700, 207], [3200, 258], [4600, 246], [5800, 198], [6600, 0]].map(Object.freeze)),
  idleRpm: 800, launchRpm: 1700, shiftUpRpm: 5650, shiftDownRpm: 2450,
  tireDamage: TIRE_DAMAGE,
  crushThresholdMps: 4, crushKneeMps: 1, crushCoefficient: 0.0024, crushStrength: 1,
});

function tireTuning(defaults, overrides) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw new TypeError('Invalid tireDamage tuning');
  for (const key of Object.keys(overrides)) {
    if (!Object.hasOwn(defaults, key)) throw new RangeError(`Unknown tireDamage parameter: ${key}`);
  }
  const result = {};
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = Object.hasOwn(overrides, key) ? overrides[key] : fallback;
    result[key] = typeof fallback === 'object' ? tireTuning(fallback, value) :
      positive(value, `tireDamage.${key}`, ['impactSpeedMps', 'minimalPullPerM', 'extraRollingN'].includes(key));
  }
  return result;
}

export function dynamicsTuning(overrides = {}, defaults = ASTER_DYNAMICS) {
  for (const key of Object.keys(overrides)) {
    if (!Object.hasOwn(ASTER_DYNAMICS, key)) throw new RangeError(`Unknown tuning parameter: ${key}`);
  }
  const t = { ...ASTER_DYNAMICS, ...defaults, ...overrides };
  for (const [key, value] of Object.entries(t)) {
    if (key !== 'tireDamage' && !Array.isArray(ASTER_DYNAMICS[key]))
      positive(value, key, ['antiRollNPerM', 'downforce', 'drag', 'rollingN', 'crushThresholdMps', 'crushKneeMps', 'rearDrive'].includes(key));
  }
  for (const key of ['centerM', 'chassisSizeM', 'chassisOffsetM']) t[key] = vector(t[key], key);
  if (t.reverseLimitMps > VEHICLE_REVERSE_LIMIT_MPS) throw new RangeError('Reverse limit exceeds the vehicle core limit');
  if (t.chassisSizeM.some(x => x <= 0) || t.wheelbaseM < 0.1 || t.compressionM >= t.restM ||
      t.efficiency > 1 || t.handbrakeGrip > 1 || t.maxSteerRad >= Math.PI / 2 || t.rearDrive > 1 ||
      t.chassisClearance >= 1 || t.chassisBelly > t.chassisClearance)
    throw new RangeError('Invalid chassis, suspension, steering or grip tuning');
  if (!Array.isArray(t.ratios) || !t.ratios.length) throw new RangeError('At least one forward gear is required');
  t.ratios = Array.from(t.ratios, (ratio, i) => {
    positive(ratio, 'gear ratio');
    if (i && ratio >= t.ratios[i - 1]) throw new RangeError('Gear ratios must be decreasing');
    return ratio;
  });
  if (!Array.isArray(t.torqueCurve) || t.torqueCurve.length < 2) throw new RangeError('At least two torque samples are required');
  t.torqueCurve = Array.from(t.torqueCurve, (sample, i) => {
    if (!Array.isArray(sample) || sample.length !== 2) throw new RangeError('Torque samples are [rpm, Nm]');
    const [rpm, torque] = sample;
    positive(rpm, 'rpm');
    positive(torque, 'torque', true);
    if (i && rpm <= t.torqueCurve[i - 1][0]) throw new RangeError('Torque RPM must be increasing');
    return [rpm, torque];
  });
  if (!(t.idleRpm === t.torqueCurve[0][0] && t.idleRpm <= t.launchRpm &&
        t.launchRpm < t.shiftDownRpm && t.shiftDownRpm < t.shiftUpRpm && t.shiftUpRpm < t.torqueCurve.at(-1)[0]))
    throw new RangeError('Invalid RPM tuning');
  const sag = t.massKg * 9.81 / (4 * t.springNPerM);
  finite(sag, 'static sag');
  if (sag >= t.compressionM) throw new RangeError('Spring rate cannot support the vehicle within compression travel');
  t.tireDamage = tireTuning(defaults.tireDamage, t.tireDamage);
  const { flat, rim, punctureAmount, rimAmount } = t.tireDamage;
  for (const key of ['radiusScale', 'grip', 'longitudinalStiffness', 'corneringStiffness']) {
    if (!(rim[key] <= flat[key] && flat[key] <= 1)) throw new RangeError(`Invalid tireDamage ${key} progression`);
  }
  if (rimAmount <= punctureAmount || rimAmount > 1 || rim.extraRollingN < flat.extraRollingN ||
      rim.minimalSpeedLimitMps > flat.minimalSpeedLimitMps || flat.minimalSpeedLimitMps > 58)
    throw new RangeError('Invalid tireDamage progression');
  return t;
}
