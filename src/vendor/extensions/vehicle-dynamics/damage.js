import { WHEEL_NAMES } from './tuning.js';
import { nearestWheel, setTires, tireState } from './tires.js';
import { accumulateDamage, impactAmount } from '../vehicle-damage/index.js';
export { DAMAGE_ZONES, newDamage } from '../vehicle-damage/index.js';
import { add, inverse, mul, rotate, sub } from './math.js';
import { impactMarks, wantsImpactMarks } from './scratch-marks.js';

export function handleImpact(car, contact, crash, onset, physics, isPedestrian) {
  const { point, normal, speed, b: other, surface } = contact;
  const impulse = mul(normal, contact.impulse ?? 0);
  const events = onset ? [['vehicle:impact', { id: car.id, speed, point, normal, other, surface, impulse }]] : [];
  if (onset && other != null && isPedestrian(other)) events.push(['vehicle:pedestrian-hit', { id: car.id, other, point, speed, impulse }]);
  if (onset && speed >= 14) {
    for (const [seat, occupantId] of car.occupants) {
      events.push(['vehicle:occupant-eject', { id: car.id, occupantId, seat, point, speed, impulse: mul(impulse, -1) }]);
    }
  }
  const total = impactAmount(crash.deltaV, car.tuning);
  const damage = total - crash.damage;
  crash.damage = total;
  let cp, localNormal;
  const model = () => {
    cp ??= contactModelPoint(car, contact, physics);
    localNormal ??= contact.localNormal ?? rotate(inverse(car.motion.quaternion), normal);
  };
  // The visible crush follows the crash's delta-v from a much lower threshold than health damage (a 30-40 km/h knock costs almost
  // no health but must still fold metal). Reported again whenever the crash's delta-v has grown, with one id per crash.
  if (crash.deltaV >= CRUMPLE_MIN_DELTA_V && crash.deltaV - (crash.crumpled ?? 0) >= CRUMPLE_STEP_DELTA_V &&
      !(other != null && isPedestrian(other))) {
    crash.crumpled = crash.deltaV;
    model();
    events.push(['vehicle:crumple', { id: car.id, crash: crash.id, deltaV: crash.deltaV, speed, point, localPoint: cp, localNormal, other,
      surface }]);
  }
  // Paint marks: a scuff where a light bump starts, gashes around the dent of a hard hit.
  if (car.damage.health && wantsImpactMarks(contact, crash, onset) && !(other != null && isPedestrian(other))) {
    model();
    events.push(...impactMarks(car, contact, crash, onset, cp, localNormal));
  }
  if (!damage || !car.damage.health) return events;
  model();
  events.push(...applyBodyDamage(car, { amount: damage, point, localPoint: cp, speed, other, deltaV: crash.deltaV, crash: crash.id,
    localNormal }));
  return events;
}
export const CRUMPLE_MIN_DELTA_V = 1.2, CRUMPLE_STEP_DELTA_V = 0.4;

// Contact points are reported in the physics body's frame, which sits `centerM` above the model origin that damage, visuals and
// `damageBody` use. Returns the point in the model frame (the world point is converted when the contact carries no local one).
export function contactModelPoint(car, contact, physics) {
  if (contact.localPoint) return add(contact.localPoint, car.tuning.centerM);
  const pose = physics.pose(car.body);
  return add(rotate(inverse(pose.quaternion), sub(contact.point, pose.position)), car.tuning.centerM);
}

export function applyBodyDamage(car, { amount, point, localPoint: cp, speed, other, deltaV, localNormal, cause, destroy, crash }) {
  if ((!amount && !destroy) || !car.damage.health) return [];
  const previousEngine = car.damage.engine;
  const zone = accumulateDamage(car.damage, { amount, localPoint: cp, localNormal, size: car.tuning.chassisSizeM, destroy });
  const index = amount >= 0.62 ? nearestWheel(car, cp, car.tuning.radiusM * 1.65) : -1;
  const wheel = WHEEL_NAMES[index];
  if (wheel) {
    car.tires[index] = { state: 'detached', damage: 1,
      deflateSeconds: car.tuning.tireDamage.deflateSeconds, flatDriveSeconds: 0 };
    setTires(car, car.tires);
    car.resampleTires = true;
  }
  const detail = { wheel, id: car.id, zone, damage: amount, health: car.damage.health, engineDamage: car.damage.engine, point, localPoint: cp,
    ...(localNormal === undefined ? {} : { localNormal, deltaV }), ...(crash === undefined ? {} : { crash }),
    ...(cause === undefined ? { speed, other } : { cause }) };
  const events = [['vehicle:damaged', detail]];
  if (wheel) events.push(['vehicle:tire-detached', { ...detail, ...tireState(car, index) }]);
  if (!destroy && previousEngine < 0.38 && car.damage.engine >= 0.38) events.push(['vehicle:engine-smoke', detail]);
  if (!destroy && previousEngine < 0.72 && car.damage.engine >= 0.72) events.push(['vehicle:engine-fire', detail]);
  if (!car.damage.health) events.push(['vehicle:destroyed', detail]);
  return events;
}
