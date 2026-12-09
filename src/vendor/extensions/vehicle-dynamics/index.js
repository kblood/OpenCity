import { enginePowerScale } from '../vehicle-damage/index.js';
import { jsonState, stateId } from '../host/state.js';
import { clamp, finite, positive, registry, vector } from '../host/system.js';
import { VEHICLE_REVERSE_LIMIT_MPS } from '../vehicle/index.js';
import { add, copyMotion, dot, headingOf, horizontal, inverse, mul, multiplyQuaternion, norm, rotate, spinQuaternion, sub, yaw, ZERO } from './math.js';
import { applyBodyDamage, contactModelPoint, DAMAGE_ZONES, handleImpact, newDamage } from './damage.js';
import { BUMP_MIN_SPEED, impactMarks, scrapeFlank, scrapeMarks } from './scratch-marks.js';
import { pushStrokes, sanitizeStrokes } from '../vehicle-damage/scratch-model.js';
import { vehicleSeatLayout } from '../vehicle/definition.js';
import { safeExit, seatWorld } from './seats.js';
import { stepChassis, tireImpactProbes } from './solver.js';
import { advanceTires, applyTireDamage, minimalTraction, nearestWheel, newTires, setTires, tireState, tireStates, validateTires } from './tires.js';
import { DEFAULT_DISTANCE_LOD, distanceBands, dynamicsTuning, validateTier, VEHICLE_DYNAMICS_STEP, VEHICLE_DYNAMICS_TIERS, WHEEL_NAMES } from './tuning.js';

export { ASTER_DYNAMICS, DEFAULT_DISTANCE_LOD, VEHICLE_DYNAMICS_STEP, VEHICLE_DYNAMICS_TIERS, WHEEL_NAMES } from './tuning.js';

const H = VEHICLE_DYNAMICS_STEP;
const EPS = 1e-10;
const SCRAPE_HOLD_TICKS = 40; // a scrape the probe keeps following for this long without a real contact report
const SCHEMA = 'gamesystems.vehicle-dynamics.v1';
const MINIMAL_GRADE = Math.PI / 6;
const MINIMAL_GRADE_TAN = Math.tan(MINIMAL_GRADE);
const MINIMAL_GRADE_COS = Math.cos(MINIMAL_GRADE);
// Car-to-car contact tilt guard. The chassis collider is a box whose faces meet another car's well above both centres of mass, so a
// head-on pair is pushed nose-up about the contact and the two bodies turn into one rigid wedge: one nose climbs, the other dives, and
// the closing speed the contact should have stopped is spent sliding up the wedge (ride-over, cars overlapping in plan). Real cars meet
// bumper to bumper near the centre of mass. While a body touches another vehicle (and briefly after) its pitch and roll rate, the spin
// about any axis but its own up axis, is limited; yaw (spin-outs) is untouched and a car in the air or on a ramp is never limited.
export const CRASH_TILT_RATE = 1; // rad/s
export const CRASH_TILT_HOLD_S = 0.25;
const longitudinalSpeed = (linear, quaternion) => dot(linear, horizontal(headingOf(quaternion)));

function filterBits(value, label) {
  if (!Number.isInteger(value) || (value | 0) !== value) throw new RangeError(`${label} must be a signed 32-bit mask`);
  return value;
}

function getTier(car, quality) {
  if (car.pinned !== null) return car.pinned;
  return VEHICLE_DYNAMICS_TIERS[Math.min(VEHICLE_DYNAMICS_TIERS.indexOf(quality), car.lod)];
}

export function createVehicleDynamicsSystem({
  vehicle, physics = null, stepPhysics = physics?.stepFixed?.bind(physics), emit = () => {},
  quality = 'high', lodDistances = DEFAULT_DISTANCE_LOD, lodHysteresisM = 5, maxFrameDt = 0.25,
  isPedestrian = () => false, enginePowerMultiplier = () => 1, scrapeEvents = false,
  crashTiltRate = CRASH_TILT_RATE, crashTiltHoldS = CRASH_TILT_HOLD_S, restAfterTicks = 90,
} = {}) {
  if (typeof vehicle?.attachMotion !== 'function') throw new TypeError('Vehicle dynamics requires the vehicle core');
  if ([emit, isPedestrian, enginePowerMultiplier].some(callback => typeof callback !== 'function')) {
    throw new TypeError('Invalid vehicle dynamics callback');
  }
  quality = validateTier(quality);
  const bands = distanceBands(lodDistances);
  positive(lodHysteresisM, 'LOD hysteresis', true);
  positive(maxFrameDt, 'maxFrameDt');
  if (maxFrameDt < H || maxFrameDt > 1) throw new RangeError('maxFrameDt must cover at least one tick and at most one second');
  if (crashTiltRate !== null) positive(crashTiltRate, 'crashTiltRate', true); // null turns the guard off
  positive(crashTiltHoldS, 'crashTiltHoldS', true);
  const tiltHoldTicks = Math.ceil(crashTiltHoldS / H);
  const cars = registry(), bodies = new Map(), occupants = new Map(), contacts = new Map(), tireContacts = new Map();
  const light = new Map(); // car -> its fastest sub-2 m/s contact this tick (scuffs, scrape starts)
  const scraping = new Set(); // cars whose scrape the probe in sustainScrapes is following
  let crashSerial = 0;
  let accumulator = 0, tick = 0, stepping = false, disposed = false;
  let unsubscribe = null;
  let surfaceGrip = 1;

  // Idle path (restAfterTicks, default 90; 0 turns it off): a car nobody drives (engine off, no throttle, nobody seated, no tire damage in progress,
  // no panel travelling) that has stood still for
  // REST_TICKS skips the driver step, the chassis solver and the tire probes, and its body is put to sleep. It wakes at once on a
  // contact, a seat taken, a tier change or a tier-less external wake, and is looked at every REST_CHECK ticks for engine, throttle,
  // a panel set moving (a trunk opened on a parked car: the driver step is what moves it), mass and a body woken from outside (a push, a teleport). A parked street of 90 cars then costs a Map walk, not 90 chassis solves.
  const REST_TICKS = restAfterTicks, REST_SPEED = 0.06, REST_SPIN = 0.08, REST_CHECK = 12;
  let restSerial = 0;

  function wakeCar(car) {
    if (!car.resting && !car.idleTicks) return;
    const sleeping = car.resting;
    car.resting = false;
    car.idleTicks = 0;
    if (sleeping && car.body != null) physics.wake?.(car.body);
  }

  const canSleepBody = () => typeof physics.sleep === 'function' && typeof physics.isSleeping === 'function';

  // True while the car should stay at rest (checked every REST_CHECK ticks while resting).
  function stillResting(car) {
    const core = car.driver.state();
    if (core.running || core.controls.throttle || car.occupants.size || car.activeTires || car.driver.panelsMoving()) return false;
    if (car.body != null && physics.isSleeping && !physics.isSleeping(car.body)) return false;
    return car.massKg === car.tuning.massKg + car.driver.cargoMassKg();
  }

  function noteIdle(car, core, linear, angular) {
    const idle = !core.running && !core.controls.throttle && car.occupants.size === 0 && !car.activeTires && !car.driver.panelsMoving() &&
      norm(linear) < REST_SPEED && norm(angular) < REST_SPIN && (car.body == null || canSleepBody());
    if (!idle || !REST_TICKS) { car.idleTicks = 0; return; }
    if (++car.idleTicks < REST_TICKS) return;
    car.resting = true;
    car.idleTicks = 0;
    if (car.body != null) physics.sleep(car.body);
  }

  function mutable() {
    if (disposed || stepping) throw new Error(disposed ? 'Vehicle dynamics is disposed' : 'Vehicle dynamics is stepping');
  }

  function checkPhysics() {
    const required = ['addBody', 'pose', 'velocity', 'remove', 'applyForce', 'raycast', 'onContact'];
    const missing = required.filter(name => typeof physics?.[name] !== 'function');
    if (typeof stepPhysics !== 'function') missing.push('stepPhysics');
    if (missing.length) throw new TypeError(`Rigid-body vehicle physics requires: ${missing.join(', ')}`);
  }

  function queueTireImpact(car, index, hit) {
    if (!tireContacts.has(car)) tireContacts.set(car, []);
    const hits = tireContacts.get(car);
    if (!hits[index] || hit.speed > hits[index].speed) hits[index] = hit;
  }

  function createBody(car, motion, massKg) {
    checkPhysics();
    unsubscribe ??= physics.onContact(contact => {
      if (!stepping) return;
      const car = bodies.get(contact.a);
      if (!car) return;
      car.resting = false;
      car.idleTicks = 0;
      if (contact.b != null && (bodies.has(contact.b) || contact.b.userData?.vehicleId !== undefined)) car.tiltGuardUntil = tick + tiltHoldTicks;
      const { impactSpeedMps, impactRadiusScale } = car.tuning.tireDamage;
      if (impactSpeedMps && contact.speed >= impactSpeedMps) {
        const local = contact.localPoint ? add(contact.localPoint, car.tuning.centerM) :
          rotate(inverse(car.motion.quaternion), sub(contact.point, car.motion.position));
        const index = nearestWheel(car, local, car.tuning.radiusM * impactRadiusScale);
        if (index >= 0 && car.tires[index].state === 'intact') queueTireImpact(car, index, contact);
      }
      if (contact.speed < 2 && !contact.continuation) {
        // Too gentle to dent anything, but it still scuffs the paint and may be the start of a scrape.
        if (scrapeEvents && (!light.has(car) || light.get(car).speed < contact.speed)) light.set(car, contact);
        return;
      }
      const otherMass = contact.otherMass ?? bodies.get(contact.b)?.massKg ?? Infinity;
      const reducedMass = Number.isFinite(otherMass) ? car.massKg * otherMass / (car.massKg + otherMass) : car.massKg;
      const pedestrian = contact.b != null && isPedestrian(contact.b);
      const impulse = pedestrian && !Number.isFinite(otherMass)
        ? Math.min(contact.impulse ?? Infinity, contact.speed * car.massKg * 80 / (car.massKg + 80))
        : contact.impulse ?? contact.speed * reducedMass;
      if (!contacts.has(contact.a)) contacts.set(contact.a, new Map());
      const byOther = contacts.get(contact.a), key = contact.pair ?? contact.b ?? null;
      const hit = byOther.get(key);
      const representative = !hit || hit.contact.speed < contact.speed ? contact : hit.contact;
      byOther.set(key, { contact: representative, impulse: (hit?.impulse ?? 0) + impulse });
    });
    const t = car.tuning;
    const [width, height, length] = t.chassisSizeM;
    const offset = sub(t.chassisOffsetM, t.centerM);
    // Keep the roof height and footprint while giving the tires room to climb a grade break.
    const clearance = height * t.chassisClearance;
    const belly = height * t.chassisBelly;
    const shape = [
      { type: 'box', size: [width, height - clearance, length], offset: add(offset, [0, clearance / 2, 0]) },
      { type: 'box', size: [width, belly, Math.min(t.wheelbaseM * t.chassisBellyLength, length)],
        offset: add(offset, [0, clearance - (height + belly) / 2, 0]) },
    ];
    return physics.addBody(shape, massKg,
      { position: add(motion.position, rotate(motion.quaternion, t.centerM)), quaternion: motion.quaternion },
      { ...car.bodyOptions, velocity: motion.linear, spin: motion.angular, contacts: true, collisionImpulse: true });
  }

  function bindBody(car, body) {
    car.crashes = new Map();
    car.resting = false;
    car.idleTicks = 0;
    if (car.body != null) {
      bodies.delete(car.body);
      physics.remove(car.body);
    }
    car.body = body;
    car.wheelRay.ignore = car.wheelRay.mask & car.bodyOptions.group ? body : undefined;
    car.impactRay.ignore = body;
    if (body != null) bodies.set(body, car);
  }

  function updateMass(car) {
    const massKg = car.tuning.massKg + car.driver.cargoMassKg();
    if (massKg === car.massKg) return;
    if (car.body != null) {
      if (typeof physics.setMass === 'function') physics.setMass(car.body, massKg);
      else bindBody(car, createBody(car, readBody(car), massKg));
    }
    car.massKg = massKg;
  }

  function syncCore(car, motion, { distanceM, wheelAngle } = {}) {
    const heading = headingOf(motion.quaternion);
    car.signedSpeed = dot(motion.linear, horizontal(heading));
    car.driver.sync({ position: motion.position, heading, speed: car.signedSpeed, travelSpeed: norm(motion.linear), distanceM, wheelAngle });
  }

  function limitTilt(car) {
    if (crashTiltRate === null || typeof physics.setVelocity !== 'function') return;
    const { linear, angular } = physics.velocity(car.body);
    const up = rotate(physics.pose(car.body).quaternion, [0, 1, 0]);
    const spin = dot(angular, up);
    const tilt = sub(angular, mul(up, spin));
    const rate = norm(tilt);
    if (rate <= crashTiltRate) return;
    physics.setVelocity(car.body, [...linear], add(mul(up, spin), mul(tilt, crashTiltRate / rate)));
  }

  function readBody(car) {
    const pose = physics.pose(car.body);
    const velocity = physics.velocity(car.body);
    return { position: sub(pose.position, rotate(pose.quaternion, car.tuning.centerM)),
      quaternion: [...pose.quaternion], linear: [...velocity.linear], angular: [...velocity.angular] };
  }

  function changeTier(car, tier) {
    if (car.tier === tier) return;
    if (car.body != null && tier === 'minimal') {
      car.motion = readBody(car);
      syncCore(car, car.motion);
      bindBody(car, null);
      car.minimalYawRate = 0;
      car.minimalRideM = car.activeTires ? minimalTraction(car).rideDropM : 0;
    } else if (car.body == null && tier !== 'minimal') {
      const massKg = car.tuning.massKg + car.driver.cargoMassKg();
      bindBody(car, createBody(car, car.motion, massKg));
      car.massKg = massKg;
      car.minimalRideM = 0;
    }
    car.tier = tier;
    car.wheels = [];
    car.treadSpeed.fill(car.signedSpeed);
    car.driveN = 0;
  }

  function followGround(car, heading, travel) {
    if (!physics?.raycast || !car.wheelRay.mask) return;
    const { position, linear } = car.motion;
    const [x, rootY, z] = position;
    const y = rootY + car.minimalRideM;
    const gradeRise = travel * MINIMAL_GRADE_TAN;
    const rise = car.tuning.radiusM * 0.5 + gradeRise;
    const drop = car.tuning.droopM + gradeRise;
    const hit = physics.raycast([x, y + rise, z], [x, y - drop, z], car.wheelRay);
    if (!hit || hit.normal[1] < MINIMAL_GRADE_COS) return;
    const [nx, ny, nz] = hit.normal;
    const vertical = (vx, vz) => -(nx * vx + nz * vz) / ny;
    const scale = Math.sqrt(2 * (1 + ny));
    const tilt = [nz / scale, 0, -nx / scale, scale / 2];
    const [fx, , fz] = horizontal(heading);
    const localForward = rotate(inverse(tilt), [fx, vertical(fx, fz), fz]);
    position[1] = hit.point[1] - car.minimalRideM;
    linear[1] = vertical(linear[0], linear[2]);
    car.motion.quaternion = multiplyQuaternion(tilt, yaw(Math.atan2(localForward[0], localForward[2])));
    car.motion.angular = [0, car.minimalYawRate, 0];
  }

  function moveMinimal(car, before, rideDropM) {
    const after = car.driver.state();
    const headingDelta = after.heading - before.heading;
    const residualVelocity = sub(car.motion.linear, mul(horizontal(before.heading), before.speed));
    const residualSpin = sub(car.motion.angular, [0, car.minimalYawRate, 0]);
    const decay = Math.exp(-2 * H);
    car.minimalYawRate = headingDelta / H;
    const attitude = multiplyQuaternion(spinQuaternion(add(residualSpin, [0, car.minimalYawRate, 0]), H), car.motion.quaternion);
    const rootShift = sub(rotate(car.motion.quaternion, car.tuning.centerM), rotate(attitude, car.tuning.centerM));
    car.motion = {
      position: add(add(after.position, mul(residualVelocity, H)), rootShift),
      quaternion: attitude,
      linear: add(mul(horizontal(after.heading), after.speed), mul(residualVelocity, decay)),
      angular: add([0, car.minimalYawRate, 0], mul(residualSpin, decay)),
    };
    car.motion.position[1] += car.minimalRideM - rideDropM;
    car.minimalRideM = rideDropM;
    followGround(car, after.heading, Math.hypot(car.motion.position[0] - before.position[0], car.motion.position[2] - before.position[2]));
    // Keep the bicycle direction independent of residual spin from the rigid body.
    car.driver.sync({ position: car.motion.position, heading: after.heading, speed: after.speed, travelSpeed: norm(car.motion.linear) });
    car.signedSpeed = dot(car.motion.linear, horizontal(headingOf(car.motion.quaternion)));
    car.rpm = after.rpm;
    car.steerRad = after.controls.steer * car.tuning.maxSteerRad;
  }

  function stopDestroyed(car, reportObserverError) {
    if (car.damage.health) return;
    car.rpm = 0;
    car.driveN = 0;
    if (!car.driver.state().running) return;
    try { vehicle.stop(car.id, 'destroyed'); } catch (error) { reportObserverError(error); }
  }

  function advance(events, reportObserverError) {
    // All cars share the world, so each car applies forces before the single world tick.
    for (const car of cars.entries.values()) {
      if (car.resting) {
        if ((tick + car.restPhase) % REST_CHECK !== 0 || stillResting(car)) continue;
        wakeCar(car);
      }
      updateMass(car);
      stopDestroyed(car, reportObserverError);
      const kinematic = car.body == null;
      const before = kinematic ? car.driver.state() : null;
      const traction = kinematic && (car.activeTires || surfaceGrip !== 1) ? minimalTraction(car) : undefined;
      if (traction) traction.brakeScale *= surfaceGrip;
      const basePower = enginePowerScale(car.damage);
      const scale = basePower && car.damage.engine ? basePower * enginePowerMultiplier(car.damage.engine, tick, car.id) : basePower;
      const engine = car.driver.step(H, { kinematic, powerScale: scale, reverseLimitMps: car.tuning.reverseLimitMps, traction });
      if (Object.hasOwn(engine, 'observerError')) reportObserverError(engine.observerError);
      if (kinematic) {
        moveMinimal(car, before, traction?.rideDropM ?? 0);
        if (car.activeTires) advanceTires(car, H, events);
        noteIdle(car, car.driver.state(), car.motion.linear, car.motion.angular);
      }
      else {
        const pose = physics.pose(car.body), velocity = physics.velocity(car.body);
        car.signedSpeed = longitudinalSpeed(velocity.linear, pose.quaternion);
        stepChassis(car, pose, velocity, physics, car.driver.state(), engine.throttle, H, tick, surfaceGrip);
        if (car.tuning.tireDamage.impactSpeedMps) {
          tireImpactProbes(car, pose, velocity, physics, H)?.forEach((hit, index) => queueTireImpact(car, index, hit));
        }
        noteIdle(car, car.driver.state(), velocity.linear, velocity.angular);
      }
    }
    stepPhysics?.(H);
    for (const car of bodies.values()) {
      if (car.resting) continue;
      if (car.tiltGuardUntil >= tick) limitTilt(car);
      car.motion = readBody(car);
      const old = car.driver.state();
      const signedSpeed = longitudinalSpeed(car.motion.linear, car.motion.quaternion);
      const [x, , z] = sub(car.motion.position, old.position);
      const travel = Math.hypot(x, z);
      syncCore(car, car.motion, { distanceM: old.distanceM + travel, wheelAngle: old.wheelAngle + signedSpeed * H / car.tuning.radiusM });
      if (car.activeTires) advanceTires(car, H, events);
    }
    for (const [car, hits] of tireContacts) {
      hits.forEach((contact, index) => {
        applyTireDamage(car, index, { amount: car.tuning.tireDamage.punctureAmount, point: [...contact.point], cause: 'impact' }, events);
      });
    }
    tireContacts.clear();
    for (const [body, hits] of contacts) {
      const car = bodies.get(body);
      for (const [other, crash] of car.crashes) {
        if (tick - crash.last > 1) car.crashes.delete(other);
      }
      for (const [other, { contact, impulse }] of hits) {
        const previous = car.crashes.get(other);
        const continuing = previous && tick - previous.last <= 1;
        if (contact.continuation && !continuing) continue;
        const crash = continuing ? previous : { id: ++crashSerial, start: tick, deltaV: 0, damage: 0, crumpled: 0, maxDeltaV: contact.maxDeltaV ?? Infinity,
          relative: [...slideOf(car, other, contact).relative] };
        crash.last = tick;
        car.crashes.set(other, crash);
        if (scrapeEvents && Math.abs(contact.normal[1]) < .48 && other != null && !isPedestrian(other) && (continuing && tick % 6 === 0 || !car.scrapeHold)) {
          const report = continuing && tick % 6 === 0;
          const { relative, tangentSpeed } = slideOf(car, other, contact);
          if (tangentSpeed > 2.4) {
            if (report) {
              events.push(['vehicle:scrape', { id: car.id, other, point: contact.point, surface: contact.surface, speed: tangentSpeed }]);
              events.push(...scrapeMarks(car, contact, relative, contactModelPoint(car, contact, physics), tick));
            }
            holdScrape(car, contact);
          }
        }
        if (tick - crash.start >= 4) continue;
        crash.deltaV = Math.min(crash.maxDeltaV, crash.deltaV + impulse / car.massKg);
        events.push(...handleImpact(car, contact, crash, !continuing, physics, isPedestrian));
      }
      stopDestroyed(car, reportObserverError);
    }
    lightContacts(events);
    sustainScrapes(events);
    contacts.clear();
  }

  // How fast the car slides along the surface it touched (world-space `relative` velocity, tangent speed).
  function slideOf(car, other, contact) {
    const otherMotion = bodies.get(other)?.motion;
    const relative = otherMotion ? sub(car.motion.linear, otherMotion.linear) : car.motion.linear;
    const normalSpeed = dot(relative, contact.normal);
    return { relative, tangentSpeed: Math.sqrt(Math.max(0, dot(relative, relative) - normalSpeed ** 2)) };
  }

  // The adapter reports a contact only while the bodies close on each other, so a car that has settled into grinding along a wall goes
  // silent (and a glancing hit may never repeat): remember the wall so sustainScrapes can follow the slide with a sideways probe.
  function holdScrape(car, contact) {
    const local = contact.localNormal ?? rotate(inverse(car.motion.quaternion), contact.normal);
    const flat = Math.hypot(local[0], local[2]) || 1;
    car.scrapeHold = { rise: contact.point[1] - car.motion.position[1], normal: [...contact.normal], tick,
      reach: Math.max(0.4, dot(sub(contact.point, car.motion.position), contact.normal) + 0.3),
      // A flank (the side, not the nose or tail) is touched along its whole length: keep its model-frame point and outward direction.
      flank: Math.abs(local[0]) / flat > 0.8 ? { model: contactModelPoint(car, contact, physics), out: [local[0] / flat, 0, local[2] / flat] } : null };
    scraping.add(car);
  }

  // The stretch of the car's side that a wall (or another car) touches: seven probes along the flank, each reaching 12 cm past the body.
  function flankScrape(car, hold, events) {
    const { chassisSizeM: [width, , length], chassisOffsetM, centerM } = car.tuning;
    const q = car.motion.quaternion, [cx, , cz] = sub(chassisOffsetM, centerM), half = width / 2, span = Math.max(0.5, length - 0.6);
    const out = rotate(q, hold.flank.out);
    let near = Infinity, far = -Infinity, handle = null, normal = null;
    for (let i = 0; i <= 6; i++) {
      const z = cz + (i / 6 - 0.5) * span;
      const from = add(add(car.motion.position, rotate(q, [cx, 0, z])), [0, hold.rise, 0]);
      const hit = physics.raycast(from, add(from, mul(out, half + 0.16)), car.impactRay);
      if (!hit || hit.distanceM > half + 0.12 || Math.abs(hit.normal[1]) >= .48 || dot(hit.normal, out) > -.6) continue;
      near = Math.min(near, z);
      far = Math.max(far, z);
      handle ??= hit.handle;
      normal ??= hit.normal;
    }
    if (!normal) return false;
    const relative = sub(car.motion.linear, handle == null ? ZERO : physics.velocity(handle).linear);
    const along = dot(relative, normal);
    const speed = Math.sqrt(Math.max(0, dot(relative, relative) - along ** 2));
    if (speed <= 2.4) return false;
    hold.tick = tick;
    hold.normal = mul(normal, -1);
    const pad = span / 12, [mx, my] = hold.flank.model;
    events.push(...scrapeFlank(car, [mx, my, far + pad + centerM[2]], [mx, my, near - pad + centerM[2]], hold.flank.out, speed, tick));
    return true;
  }

  // Light touches (under 2 m/s closing, which the crash path ignores): a scuff where a bump starts, and the start of a scrape when the
  // car is sliding along what it touched.
  function lightContacts(events) {
    for (const [car, contact] of light) {
      const other = contact.pair ?? contact.b ?? null;
      if (bodies.get(car.body) !== car || !car.damage.health || (other != null && isPedestrian(other)) || Math.abs(contact.normal[1]) >= .48) continue;
      if (contact.speed >= BUMP_MIN_SPEED && tick >= (car.scuffAfter ?? 0)) {
        car.scuffAfter = tick + 30;
        const localNormal = contact.localNormal ?? rotate(inverse(car.motion.quaternion), contact.normal);
        events.push(...impactMarks(car, contact, { id: ++crashSerial, deltaV: 0, relative: [...slideOf(car, other, contact).relative] }, true,
          contactModelPoint(car, contact, physics), localNormal));
      }
      if (!car.scrapeHold && other != null && slideOf(car, other, contact).tangentSpeed > 2.4) holdScrape(car, contact);
    }
    light.clear();
  }

  // Scrape marks for a car that is still sliding along what it hit but no longer reports contacts (see the scrapeHold above): every
  // sixth tick a probe from the car's centre towards the wall confirms it is still there, and the sliding speed still counts.
  function sustainScrapes(events) {
    for (const car of scraping) {
      const hold = car.scrapeHold;
      if (!hold || bodies.get(car.body) !== car || tick - hold.tick > SCRAPE_HOLD_TICKS) { car.scrapeHold = null; scraping.delete(car); continue; }
      if (hold.tick === tick || tick % 6 !== 0) continue;
      if (hold.flank) {
        if (!flankScrape(car, hold, events)) { car.scrapeHold = null; scraping.delete(car); }
        continue;
      }
      const from = [car.motion.position[0], car.motion.position[1] + hold.rise, car.motion.position[2]];
      const hit = physics.raycast(from, add(from, mul(hold.normal, hold.reach)), car.impactRay);
      if (!hit || Math.abs(hit.normal[1]) >= .48 || dot(hit.normal, hold.normal) > -.6) { car.scrapeHold = null; scraping.delete(car); continue; }
      const relative = sub(car.motion.linear, hit.handle == null ? ZERO : physics.velocity(hit.handle).linear);
      const normalSpeed = dot(relative, hold.normal);
      if (Math.sqrt(Math.max(0, dot(relative, relative) - normalSpeed ** 2)) <= 2.4) { car.scrapeHold = null; scraping.delete(car); continue; }
      hold.tick = tick;
      hold.normal = mul(hit.normal, -1);
      hold.reach = hit.distanceM + 0.3;
      const contact = { normal: hold.normal, point: hit.point, surface: hit.surface };
      events.push(...scrapeMarks(car, contact, relative, contactModelPoint(car, contact, physics), tick));
    }
  }

  function state(car) {

    const core = car.driver.state();
    const motion = car.body == null ? car.motion : readBody(car);
    const center = add(motion.position, rotate(motion.quaternion, car.tuning.centerM));
    return {
      id: car.id, tier: car.tier, pinnedTier: car.pinned, ...copyMotion(motion),
      massKg: car.tuning.massKg + car.driver.cargoMassKg(),
      speed: longitudinalSpeed(motion.linear, motion.quaternion), steerRad: car.steerRad, driveForceN: car.driveN, rpm: car.rpm,
      gear: core.controls.gear === 1 ? car.gear + 1 : core.controls.gear,
      wheels: car.wheels.map(w => ({ id: w.name, grounded: w.grounded, compressionM: w.compressionM,
        position: add(center, rotate(motion.quaternion, w.localHub)), slipAngle: w.slipAngle ?? 0, slipRatio: w.slipRatio ?? 0 })),
      tires: tireStates(car), tireRideDropM: car.minimalRideM,
      health: car.damage.health, engineDamage: car.damage.engine, zones: { ...car.damage.zones },
      ...(car.damage.scratches ? { scratches: car.damage.scratches } : {}),
      engineSmoke: car.damage.engine >= 0.38, engineFire: car.damage.engine >= 0.72, destroyed: car.damage.health === 0,
      occupants: Object.fromEntries(car.occupants),
    };
  }

  // Upright, not spinning, and no faster than `maxSpeed` m/s (stopped by default; a running entry allows more).
  const STOPPED_SPEED = 0.5;
  const motionOf = car => car.body == null ? car.motion : readBody(car);
  const settledUpright = (car, maxSpeed = STOPPED_SPEED, motion = motionOf(car)) =>
    norm(motion.linear) <= maxSpeed && norm(motion.angular) <= 0.6 && rotate(motion.quaternion, [0, 1, 0])[1] >= 0.75;
  const stoppedUpright = car => settledUpright(car);

  function seatMap(layout, parts) {
    return new Map((vehicleSeatLayout(layout, parts)?.seats ?? []).map(seat => [seat.id, seat]));
  }

  function frontSeatToFold(car, seat) {
    if (!seat.requiresFrontSeatFolded) return undefined;
    return car.frontSeats.get(seat.door);
  }

  function clearSeatClaim(car, occupantId, seat) {
    car.occupants.delete(seat);
    occupants.delete(occupantId);
  }

  const api = {
    get quality() { return quality; },
    setSurfaceGrip(value) {
      mutable();
      if (!Number.isFinite(value) || value <= 0 || value > 1) throw new RangeError('Surface grip must be in (0, 1]');
      surfaceGrip = value;
    },
    add(id, { tuning, tier = null, seats, motion, group = 8, mask = -1, terrainMask = -1, exitMask = -1, userData = {} } = {}) {
      mutable();
      stateId(id);
      if (cars.entries.has(id)) throw new Error(`Duplicate dynamics id: ${id}`);
      const core = vehicle.state(id);
      const definition = vehicle.definition(id);
      const t = dynamicsTuning(tuning, definition.dynamics);
      const layout = seatMap(seats === undefined ? definition.seats : seats, definition.parts);
      const frontSeats = new Map([...layout.values()].filter(seat => !seat.requiresFrontSeatFolded)
        .map(seat => [seat.door, seat.id]));
      const initial = copyMotion({ position: core.position, quaternion: yaw(core.heading),
        linear: mul(horizontal(core.heading), core.speed), angular: ZERO, ...motion });
      const car = {
        id, definition, tier: 'minimal', pinned: tier === null ? null : validateTier(tier), lod: 3, tuning: t,
        motion: initial, body: null, wheels: [], treadSpeed: [0, 0, 0, 0], gear: 0, rpm: 0, steerRad: 0,
        signedSpeed: 0, driveN: 0, minimalYawRate: 0, minimalRideM: 0, resampleTires: false, resting: false, idleTicks: 0, restPhase: restSerial++ % REST_CHECK,
        damage: newDamage(), seats: layout, frontSeats, occupants: new Map(), massKg: t.massKg,
        bodyOptions: { group: filterBits(group, 'group'), mask: filterBits(mask, 'mask'), userData: { ...userData, vehicleId: id },
          linearDamping: 0, angularDamping: 0.25 },
        wheelRay: { mask: filterBits(terrainMask, 'terrainMask') }, exitRay: { mask: filterBits(exitMask, 'exitMask') },
      };
      car.impactRay = { group: car.bodyOptions.group, mask: car.bodyOptions.mask };
      setTires(car, newTires());
      car.driver = vehicle.attachMotion(id);
      try {
        updateMass(car);
        changeTier(car, getTier(car, quality));
        syncCore(car, initial);
        car.treadSpeed.fill(car.signedSpeed);
        cars.add(id, car);
      } catch (error) {
        bindBody(car, null);
        car.driver.detach();
        throw error;
      }
      return state(car);
    },
    remove(id) {
      mutable();
      const car = cars.entries.get(id);
      if (!car) return false;
      bindBody(car, null);
      car.driver.detach();
      for (const occupant of car.occupants.values()) occupants.delete(occupant);
      return cars.remove(id);
    },
    state(id) { return state(cars.get(id)); },
    body(id) { return cars.get(id).body; },
    damageBody(id, { amount, point, localPoint, cause = 'damage', destroy = false } = {}) {
      mutable();
      const car = cars.get(id);
      wakeCar(car);
      amount = positive(amount, 'body damage', true);
      if (amount > 1) throw new RangeError('Body damage must be within [0, 1]');
      if (typeof destroy !== 'boolean') throw new TypeError('Invalid destroy flag');
      stateId(cause, 'body damage cause');
      point = vector(point, 'body hit point');
      localPoint = vector(localPoint, 'local body hit point');
      const events = applyBodyDamage(car, { amount, point, localPoint, cause, destroy });
      let failed = false, firstError;
      const report = error => {
        if (failed) return;
        failed = true;
        firstError = error;
      };
      if (events.length) stopDestroyed(car, report);
      for (const [name, detail] of events) {
        try { emit(name, detail); } catch (error) { report(error); }
      }
      if (failed) throw firstError;
      return events.length > 0;
    },
    setBodyDamage(id, damage) {
      mutable();
      const car = cars.get(id);
      wakeCar(car);
      car.damage = jsonState(validateDamage(damage));
      stopDestroyed(car, error => { throw error; });
      return state(car);
    },
    // Paint scratches (vehicle-damage scratch-model.js): wiped by a respray or repair, and addable by hand (tests, scripted scenes).
    clearScratches(id) {
      mutable();
      const car = cars.get(id);
      const had = car.damage.scratches?.length ?? 0;
      delete car.damage.scratches;
      car.scratchTrail = undefined;
      return had;
    },
    addScratches(id, strokes) {
      mutable();
      const car = cars.get(id);
      const clean = sanitizeStrokes(strokes);
      if (!clean.length) return 0;
      pushStrokes(car.damage.scratches ??= [], clean);
      emit('vehicle:scratch', { id, strokes: clean, extended: false });
      return clean.length;
    },
    damageTire(id, wheel, { amount, point = null, cause = 'damage', burst = false } = {}) {
      mutable();
      const car = cars.get(id), index = WHEEL_NAMES.indexOf(wheel);
      if (index < 0) throw new RangeError(`Unknown vehicle wheel: ${wheel}`);
      wakeCar(car);
      amount = positive(amount === undefined ? car.tuning.tireDamage.punctureAmount : amount, 'tire damage', true);
      if (amount > 1) throw new RangeError('Tire damage must be within [0, 1]');
      if (point !== null) point = vector(point, 'tire hit point');
      stateId(cause, 'tire damage cause');
      const events = [];
      applyTireDamage(car, index, burst ? { amount, point, cause, burst } : { amount, point, cause }, events);
      const result = tireState(car, index);
      for (const [name, detail] of events) emit(name, detail);
      return result;
    },
    wheelAt(id, worldPoint, radius) {
      const car = cars.get(id), point = vector(worldPoint, 'tire hit point');
      radius = positive(radius === undefined ? car.tuning.radiusM * 1.25 : radius, 'wheel hit radius', true);
      const motion = car.body == null ? car.motion : readBody(car);
      const index = nearestWheel(car, rotate(inverse(motion.quaternion), sub(point, motion.position)), radius);
      return WHEEL_NAMES[index] ?? null;
    },
    repairTires(id) {
      mutable();
      const car = cars.get(id);
      if (car.activeTires) car.resampleTires = true;
      setTires(car, newTires());
      return tireStates(car);
    },
    setQuality(value) {
      mutable();
      value = validateTier(value);
      for (const car of cars.entries.values()) changeTier(car, getTier(car, value));
      quality = value;
    },
    setTier(id, value) {
      mutable();
      const car = cars.get(id);
      const pinned = value === null ? null : validateTier(value);
      changeTier(car, getTier({ ...car, pinned }, quality));
      car.pinned = pinned;
      return car.tier;
    },
    updateLOD(position) {
      mutable();
      position = vector(position, 'LOD observer position');
      for (const car of cars.entries.values()) {
        const distance = norm(sub(car.motion.position, position));
        let lod = car.lod;
        while (lod > 0 && distance > bands[3 - lod] + lodHysteresisM) lod--;
        while (lod < 3 && distance < Math.max(0, bands[2 - lod] - lodHysteresisM)) lod++;
        if (lod === car.lod) continue;
        changeTier(car, getTier({ ...car, lod }, quality));
        car.lod = lod;
      }
    },
    step(dt) {
      mutable();
      positive(dt, 'dt', true);
      if (!dt) return;
      accumulator += Math.min(dt, maxFrameDt);
      const events = [];
      let failed = false, firstError;
      const reportObserverError = error => {
        if (failed) return;
        failed = true;
        firstError = error;
      };
      stepping = true;
      try {
        while (accumulator + EPS >= H) {
          accumulator = Math.max(0, accumulator - H);
          advance(events, reportObserverError);
          tick++;
        }
      } finally {
        stepping = false;
        contacts.clear();
        tireContacts.clear();
      }
      for (const [name, detail] of events) {
        try { emit(name, detail); } catch (error) { reportObserverError(error); }
      }
      if (failed) throw firstError;
    },
    seatPose(id, seat) {
      const car = cars.get(id), anchor = car.seats.get(seat);
      if (!anchor) throw new Error(`Unknown vehicle seat: ${seat}`);
      return seatWorld(car, anchor);
    },
    nearestEntry(position, { maxDistance = 2 } = {}) {
      const from = vector(position);
      let closest = positive(maxDistance, 'maxDistance', true), best = null;
      for (const car of cars.entries.values()) {
        if (!car.seats.size || !car.damage.health || !stoppedUpright(car)) continue;
        const parts = vehicle.state(car.id).parts;
        for (const seat of car.seats.values()) {
          const front = frontSeatToFold(car, seat);
          if (car.occupants.has(seat.id) || car.occupants.has(front) || parts[seat.door].locked) continue;
          const anchor = seatWorld(car, seat);
          const distance = norm(sub(anchor.entry, from));
          if (distance > closest || (best && distance === closest)) continue;
          closest = distance;
          best = { vehicleId: car.id, seat: seat.id, distance, ...anchor };
        }
      }
      return best;
    },
    /**
     * Claims `seat` for `occupantId`. The car must be upright and stopped, unless `maxSpeed` (m/s) allows a running
     * entry: an animated boarding of a car still rolling at up to that speed. A moving car's door does not open on
     * request (the caller's animation swings it), but a locked one still refuses.
     */
    enter(id, occupantId, seat, { maxSpeed = STOPPED_SPEED } = {}) {
      mutable();
      stateId(occupantId, 'occupant id');
      const car = cars.get(id), anchor = car.seats.get(seat);
      if (!anchor) return { ok: false, reason: 'seat' };
      if (car.occupants.has(seat) || occupants.has(occupantId)) return { ok: false, reason: 'occupied' };
      if (!car.damage.health) return { ok: false, reason: 'destroyed' };
      const motion = motionOf(car);
      if (!settledUpright(car, Math.max(STOPPED_SPEED, maxSpeed), motion)) return { ok: false, reason: 'unsafe-pose' };
      const foldedFrontSeat = frontSeatToFold(car, anchor);
      if (car.occupants.has(foldedFrontSeat)) return { ok: false, reason: 'front-seat-occupied' };
      const rolling = norm(motion.linear) > STOPPED_SPEED;
      if (rolling ? vehicle.state(id).parts[anchor.door].locked : !vehicle.setPart(id, anchor.door, 1)) return { ok: false, reason: 'door' };
      wakeCar(car);
      car.occupants.set(seat, occupantId);
      occupants.set(occupantId, { id, seat });
      const detail = { vehicleId: id, occupantId, seat, ...seatWorld(car, anchor),
        ...(foldedFrontSeat === undefined ? {} : { foldedFrontSeat }) };
      emit('vehicle:entered', detail);
      return { ok: true, ...detail };
    },
    exit(id, occupantId) {
      mutable();
      const car = cars.get(id), occupation = occupants.get(occupantId);
      if (!occupation || occupation.id !== id) return { ok: false, reason: 'occupant' };
      if (!stoppedUpright(car)) return { ok: false, reason: 'unsafe-pose' };
      const anchor = car.seats.get(occupation.seat);
      if (vehicle.state(id).parts[anchor.door].locked) return { ok: false, reason: 'door' };
      const foldedFrontSeat = frontSeatToFold(car, anchor);
      if (car.occupants.has(foldedFrontSeat)) return { ok: false, reason: 'front-seat-occupied' };
      const target = safeExit(car, anchor, physics);
      if (!target) return { ok: false, reason: 'blocked-exit' };
      if (!vehicle.setPart(id, anchor.door, 1)) return { ok: false, reason: 'door' };
      clearSeatClaim(car, occupantId, occupation.seat);
      const detail = { vehicleId: id, occupantId, seat: occupation.seat, ...target,
        ...(foldedFrontSeat === undefined ? {} : { foldedFrontSeat }) };
      emit('vehicle:exited', detail);
      return { ok: true, ...detail };
    },
    releaseOccupant(id, occupantId) {
      mutable();
      const car = cars.get(id), occupation = occupants.get(occupantId);
      if (!occupation || occupation.id !== id) return false;
      clearSeatClaim(car, occupantId, occupation.seat);
      return true;
    },
    capture() {
      mutable();
      return jsonState({ schema: SCHEMA, tick, accumulator, quality, vehicles: [...cars.entries.values()].map(car => {
        const core = car.driver.state();
        const cargoMassKg = car.driver.cargoMassKg();
        const motion = car.body == null ? car.motion : readBody(car);
        const heading = car.body == null ? core.heading : headingOf(motion.quaternion);
        const speed = car.body == null ? core.speed : clamp(dot(motion.linear, horizontal(heading)), -VEHICLE_REVERSE_LIMIT_MPS, 58);
        return { id: car.id, definitionId: car.definition.id, motion, ...(cargoMassKg ? { cargoMassKg } : {}), tuning: car.tuning, seats: [...car.seats.values()], pinned: car.pinned,
          lod: car.lod, gear: car.gear, rpm: car.rpm, steerRad: car.steerRad, treadSpeed: car.treadSpeed, damage: car.damage,
          tires: car.tires, occupants: [...car.occupants], minimalYawRate: car.minimalYawRate, minimalRideM: car.minimalRideM,
          coreMotion: { heading, speed, distanceM: core.distanceM, wheelAngle: core.wheelAngle } };
      }) });
    },
    prepareRestore(raw) {
      mutable();
      const data = jsonState(raw);
      if (data.schema !== SCHEMA || !Array.isArray(data.vehicles) || data.vehicles.length !== cars.entries.size)
        throw new Error('Vehicle dynamics topology differs');
      if (!Number.isSafeInteger(data.tick) || data.tick < 0 || data.accumulator < 0 || data.accumulator >= H)
        throw new RangeError('Invalid vehicle dynamics clock');
      finite(data.accumulator, 'clock remainder');
      const restoredQuality = validateTier(data.quality);
      const staged = new Map(), savedOccupants = new Map();
      for (const saved of data.vehicles) {
        const car = cars.get(saved.id);
        const definitionId = saved.definitionId === undefined && car.definition.schema === 1 ? car.definition.id : saved.definitionId;
        if (definitionId !== car.definition.id) throw new Error('Vehicle dynamics definition differs');
        const layout = seatMap({ schema: 'gamesystems.vehicle-seats.v1', seats: saved.seats }, car.definition.parts);
        if (staged.has(car.id) || !saved.tuning || JSON.stringify(dynamicsTuning(saved.tuning)) !== JSON.stringify(car.tuning) ||
            JSON.stringify([...layout.values()]) !== JSON.stringify([...car.seats.values()]))
          throw new Error('Vehicle dynamics tuning or seat topology differs');
        const pinned = saved.pinned === null ? null : validateTier(saved.pinned);
        if (!Number.isInteger(saved.lod) || saved.lod < 0 || saved.lod > 3 || !Number.isInteger(saved.gear) ||
            saved.gear < 0 || saved.gear >= car.tuning.ratios.length) throw new RangeError('Invalid saved LOD or gear');
        const tier = getTier({ ...car, pinned, lod: saved.lod }, restoredQuality);
        if (tier !== 'minimal') checkPhysics();
        const m = saved.coreMotion;
        finite(m.heading, 'heading');
        if (finite(m.speed, 'speed') < -VEHICLE_REVERSE_LIMIT_MPS || m.speed > 58) throw new RangeError('Invalid core speed');
        positive(m.distanceM, 'distanceM', true);
        finite(m.wheelAngle, 'wheel angle');
        const damage = validateDamage(saved.damage);
        const tires = validateTires(saved.tires, car.tuning.tireDamage);
        const minimalRideM = positive(saved.minimalRideM === undefined ? 0 : saved.minimalRideM, 'saved tire ride drop', true);
        if (minimalRideM > car.tuning.radiusM * (1 - car.tuning.tireDamage.rim.radiusScale) ||
            (tier !== 'minimal' && minimalRideM !== 0)) throw new RangeError('Invalid saved tire ride drop');
        const occupation = new Map();
        if (!Array.isArray(saved.occupants)) throw new TypeError('Invalid saved occupancy');
        for (const [seat, occupant] of saved.occupants) {
          stateId(occupant, 'occupant id');
          if (!car.seats.has(seat) || occupation.has(seat) || savedOccupants.has(occupant)) throw new Error('Invalid saved seat occupancy');
          occupation.set(seat, occupant);
          savedOccupants.set(occupant, { id: car.id, seat });
        }
        if (!Array.isArray(saved.treadSpeed) || saved.treadSpeed.length !== 4 || !saved.treadSpeed.every(Number.isFinite))
          throw new TypeError('Invalid wheel tread speeds');
        const rpm = positive(saved.rpm, 'rpm', true), steerRad = finite(saved.steerRad, 'steerRad');
        if (rpm > Math.max(6500, car.tuning.torqueCurve.at(-1)[0]) || Math.abs(steerRad) > car.tuning.maxSteerRad)
          throw new RangeError('Invalid saved RPM or steering angle');
        const cargoMassKg = positive(saved.cargoMassKg === undefined ? 0 : saved.cargoMassKg, 'saved cargo mass', true);
        const next = { tier, pinned, lod: saved.lod, massKg: car.tuning.massKg + cargoMassKg, gear: saved.gear, motion: copyMotion(saved.motion), occupants: occupation,
          rpm, steerRad, treadSpeed: saved.treadSpeed,
          damage, minimalYawRate: finite(saved.minimalYawRate, 'bicycle yaw rate'), minimalRideM };
        staged.set(car.id, { car, next, tires, coreMotion: { ...m }, saved: { ...saved, tires, minimalRideM } });
      }
      const plan = {
        state(id) {
          if (!staged.has(id)) throw new Error(`Unknown staged vehicle dynamics id: ${id}`);
          return jsonState(staged.get(id).saved);
        },
        commit() {
          mutable();
          if (cars.entries.size !== staged.size) throw new Error('Vehicle dynamics topology changed after staging');
          for (const [id, { car }] of staged) {
            if (cars.get(id) !== car) throw new Error('Vehicle dynamics changed after staging');
            car.driver.state();
          }
          const replacements = new Map();
          try {
            for (const { car, next } of staged.values()) {
              replacements.set(car, next.tier === 'minimal' ? null : createBody(car, next.motion, next.massKg));
            }
          } catch (error) {
            for (const body of replacements.values()) if (body != null) physics.remove(body);
            throw error;
          }
          occupants.clear();
          for (const [id, owner] of savedOccupants) occupants.set(id, { ...owner });
          for (const { car, next, tires, coreMotion } of staged.values()) {
            bindBody(car, replacements.get(car));
            Object.assign(car, next, { damage: jsonState(next.damage), motion: copyMotion(next.motion),
              occupants: new Map(next.occupants), treadSpeed: [...next.treadSpeed], wheels: [], driveN: 0, resampleTires: false });
            setTires(car, jsonState(tires));
            car.signedSpeed = dot(car.motion.linear, horizontal(headingOf(car.motion.quaternion)));
            car.driver.sync({ ...coreMotion, position: car.motion.position, travelSpeed: norm(car.motion.linear) });
          }
          quality = restoredQuality;
          tick = data.tick;
          accumulator = data.accumulator;
        },
        notify() { for (const { car } of staged.values()) emit('vehicle:dynamics-restored', state(car)); },
      };
      return plan;
    },
    restore(data) { const plan = api.prepareRestore(data); plan.commit(); plan.notify(); },
    dispose() {
      if (disposed) return;
      mutable();
      for (const id of cars.entries.keys()) api.remove(id);
      unsubscribe?.();
      cars.dispose();
      disposed = true;
    },
  };
  return api;
}

function validateDamage(damage) {
  if (!damage?.zones || Object.keys(damage.zones).length !== DAMAGE_ZONES.length) throw new TypeError('Invalid damage zones');
  for (const n of [damage.health, damage.engine, ...DAMAGE_ZONES.map(zone => damage.zones[zone])]) {
    if (finite(n, 'damage') < 0 || n > 1) throw new RangeError('Damage values must be within [0, 1]');
  }
  return damage.scratches === undefined ? damage : { ...damage, scratches: sanitizeStrokes(damage.scratches) };
}

export default function vehicleDynamicsExtension(options = {}) {
  let api;
  return {
    id: 'vehicle-dynamics',
    requires: ['vehicle'],
    quality: VEHICLE_DYNAMICS_TIERS,
    init(ctx) {
      api = createVehicleDynamicsSystem({ ...options, vehicle: ctx.get('vehicle'), physics: ctx.physics, emit: ctx.emit, quality: ctx.quality });
      return api;
    },
    update(dt) { api.step(dt); },
    setQuality(value) { api.setQuality(value); },
    dispose() { api?.dispose(); },
  };
}
