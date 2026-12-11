// Paint marks from contacts (vehicle-damage scratch-model.js): the dynamics layer turns a car's sliding and bumping into scratch
// strokes in the model frame. They are stored on the car's damage record (`damage.scratches`, so a save, a retired traffic car and a
// repair that resets the damage all handle them for free) and reported as `vehicle:scratch` for whichever visual draws the car.
import { MAX_STROKES, bumpStroke, gashStrokes, newTrail, pushStrokes, reinforce, scrapeSample, scrapeSpan, trailWarm } from '../vehicle-damage/scratch-model.js';
import { dot, inverse, mul, rotate, sub } from './math.js';
import { VEHICLE_DYNAMICS_STEP } from './tuning.js';

export const BUMP_MIN_SPEED = 0.9;      // m/s closing speed that scuffs the paint
export const GASH_DELTA_V = [3, 7];      // crash delta-v (m/s) at which gashes appear around the dent, then more

// A new scrape over an older one's line deepens the older stroke (scratch-model reinforce) and carries on as it.
function scrapeResult(car, trail, result) {
  if (!result) return [];
  if (result.added) {
    const older = reinforce(car.damage.scratches ?? [], result.stroke);
    if (older) { trail.stroke = older; return [store(car, [older], true)]; }
  }
  return [store(car, [result.stroke], !result.added)];
}

const store = (car, strokes, extended = false) => {
  const list = car.damage.scratches ??= [];
  if (!extended) pushStrokes(list, strokes, MAX_STROKES);
  return ['vehicle:scratch', { id: car.id, strokes, extended }];
};

// A scraping contact (the car slides along what it touches): the world-space `relative` velocity of the car against the other body.
export function scrapeMarks(car, contact, relative, localPoint, tick) {
  const normal = contact.localNormal ?? rotate(inverse(car.motion.quaternion), contact.normal);
  const slideWorld = sub(relative, mul(contact.normal, dot(relative, contact.normal)));
  const speed = Math.hypot(...slideWorld);
  const trail = car.scratchTrail ??= newTrail();
  const dt = Math.max(VEHICLE_DYNAMICS_STEP, (tick - trail.tick) * VEHICLE_DYNAMICS_STEP);
  if (!trailWarm(trail, tick)) trail.stroke = null;
  trail.tick = tick;
  const result = scrapeSample(trail, { point: localPoint, normal, slide: rotate(inverse(car.motion.quaternion), mul(slideWorld, 1 / (speed || 1))),
    speed, dt: Math.min(dt, 0.25), serial: ++trail.serial + (tick << 4) });
  return scrapeResult(car, trail, result);
}

// A flank rubbing a wall: `front` and `rear` are model-frame points of the touching span of the side, `normal` the flank's outward
// normal (model frame).
export function scrapeFlank(car, front, rear, normal, speed, tick) {
  const trail = car.scratchTrail ??= newTrail();
  if (!trailWarm(trail, tick, 90)) trail.stroke = null;
  trail.tick = tick;
  const result = scrapeSpan(trail, { front, rear, normal, speed, serial: ++trail.serial + (tick << 4) });
  return scrapeResult(car, trail, result);
}

// Whether this contact tick can add a mark, so the model-frame point is only worked out when it does.
export const wantsImpactMarks = (contact, crash, onset) =>
  (onset && contact.speed >= BUMP_MIN_SPEED) || ((crash.gashes ?? 0) < GASH_DELTA_V.length && crash.deltaV >= GASH_DELTA_V[crash.gashes ?? 0]);

// The way the bodies slid at an impact, as a model-frame unit vector along the surface, or null when they met square on. `relative`
// is the world-space velocity of the car against what it hit (`crash.relative`, kept from the crash's first contact).
export function impactSlide(car, relative, localNormal) {
  if (!relative) return null;
  const local = rotate(inverse(car.motion.quaternion), relative);
  const along = sub(local, mul(localNormal, dot(local, localNormal)));
  const speed = Math.hypot(...along);
  return speed > 0.6 ? mul(along, 1 / speed) : null;
}

// An impact that started or deepened: a scuff where a light bump starts, and gashes at the struck spot as the crash's delta-v grows.
export function impactMarks(car, contact, crash, onset, localPoint, localNormal) {
  const events = [];
  const trail = car.scratchTrail ??= newTrail();
  const serial = (crash.id << 6) + ++trail.serial;
  const slide = impactSlide(car, crash.relative, localNormal);
  if (onset && contact.speed >= BUMP_MIN_SPEED) {
    events.push(store(car, [bumpStroke({ point: localPoint, normal: localNormal, speed: contact.speed, serial, slide })]));
  }
  const stage = crash.gashes ?? 0;
  if (stage < GASH_DELTA_V.length && crash.deltaV >= GASH_DELTA_V[stage]) {
    crash.gashes = stage + 1;
    events.push(store(car, gashStrokes({ point: localPoint, normal: localNormal, deltaV: crash.deltaV, serial, stage, slide })));
  }
  return events;
}
