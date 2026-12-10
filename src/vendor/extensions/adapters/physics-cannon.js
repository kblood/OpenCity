// Physics adapter for cannon-es (the bottle demo). Implements the interface in ../host/physics.js on a CANNON.World
// the game owns, plus step(dt) for the game loop: a fixed-step world.step, removals deferred to the end of the step,
// then contact reports, then onStep listeners. This is the only GameSystems module that imports cannon-es (a demo test
// fails otherwise). Requires the game to provide `cannon-es` (the sync script copies this file next to the game's
// node_modules).
import * as CANNON from 'cannon-es';
import { vec, quat } from '../host/physics.js';
import { terrainMesh } from '../host/physics-shapes.js';

// world: allowSleep / friction / restitution are applied to the world (passed in or the default one) when given.
export const CANNON_DEFAULTS = Object.freeze({ fixedStep: 1 / 120, maxSubSteps: 8, maxDt: 0.08, contactSpeed: 0.45 });

function makeShape(s) {
  switch (s.type) {
    case 'box': { const [x, y, z] = vec(s.size, [1, 1, 1]); return new CANNON.Box(new CANNON.Vec3(Math.max(1e-3, x / 2), Math.max(1e-3, y / 2), Math.max(1e-3, z / 2))); }
    case 'sphere': return new CANNON.Sphere(s.radius);
    // cannon-es cylinders are Y-up and centred, like three.js CylinderGeometry.
    case 'cylinder': return new CANNON.Cylinder(s.radius, s.radiusBottom ?? s.radius, s.height, s.segments ?? 10);
    case 'trimesh': { const { vertices, indices } = terrainMesh(s); return new CANNON.Trimesh(vertices, indices); }
    default: throw new TypeError(`Unknown physics shape type: ${s?.type}`);
  }
}

function setPose(body, pose) {
  if (!pose) return;
  if (pose.position) body.position.set(...vec(pose.position));
  if (pose.quaternion) body.quaternion.set(...quat(pose.quaternion));
}

const xyz = v => [v.x, v.y, v.z];

export function createCannonPhysics(world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.81, 0) }), options = {}) {
  const cfg = { ...CANNON_DEFAULTS, ...options };
  if (cfg.gravity !== undefined) world.gravity.set(...vec(cfg.gravity));
  if (cfg.velocityIterations !== undefined) world.solver.iterations = cfg.velocityIterations;
  if (cfg.allowSleep !== undefined) world.allowSleep = cfg.allowSleep;
  if (cfg.friction !== undefined) world.defaultContactMaterial.friction = cfg.friction;
  if (cfg.restitution !== undefined) world.defaultContactMaterial.restitution = cfg.restitution;
  const handles = new Map(); // CANNON.Body -> handle (bodies created through addBody)
  const joints = new Set(), preStepListeners = new Set();
  let disposed = false;
  const contactListeners = new Set(), stepListeners = new Set();
  const contacts = [], removals = new Set();
  const inverse = new CANNON.Quaternion(), local = new CANNON.Vec3();
  const impactPairs = new Map();
  const pairKey = (a, b) => a.id < b.id ? a.id + ":" + b.id : b.id + ":" + a.id;
  let stepping = false, exactStep = null, collectingImpulses = false;
  const alive = handle => handles.get(handle?.body) === handle;

  function updateInertia({ body, inertia }) {
    if (!inertia) return;
    body.inertia.set(...vec(inertia));
    body.invInertia.set(...vec(inertia).map(value => value > 0 ? 1 / value : 0));
    body.updateInertiaWorld(true);
  }

  const centroid = new CANNON.Vec3();
  function contactCentroid(body, other) {
    let count = 0;
    centroid.set(0, 0, 0);
    for (const equation of world.contacts) {
      const r = equation.bi === body && equation.bj === other ? equation.ri : equation.bj === body && equation.bi === other ? equation.rj : null;
      if (!r) continue;
      centroid.vadd(r, centroid);
      count++;
    }
    return count ? centroid.scale(1 / count, centroid) : null;
  }

  function onCollide(handle, e) {
    if (!contactListeners.size || !alive(handle)) return;
    const normalSpeed = e.contact.getImpactVelocityAlongNormal();
    const speed = handle.collisionImpulse ? normalSpeed : Math.abs(normalSpeed);
    if (speed < cfg.contactSpeed) return;
    // Copy plain values: cannon reuses its contact objects after this callback.
    const body = handle.body, selfIsA = e.contact.bi === body, n = e.contact.ni, sign = selfIsA ? 1 : -1;
    // The centroid of every contact this pair has this step, not the one that raised the event: a flat face touches at several
    // corners, and one of them alone puts a head-on dent on a headlamp.
    const r = contactCentroid(body, e.body) ?? (selfIsA ? e.contact.ri : e.contact.rj);
    const p = body.position, normal = [n.x * sign, n.y * sign, n.z * sign];
    body.quaternion.conjugate(inverse);
    const localPoint = xyz(inverse.vmult(r, local));
    const localNormal = xyz(inverse.vmult(new CANNON.Vec3(...normal), local));
    const otherMass = e.body.type === CANNON.Body.DYNAMIC ? e.body.mass || Infinity : Infinity, selfMass = body.mass || Infinity;
    const reduced = Number.isFinite(otherMass) ? (Number.isFinite(selfMass) ? selfMass * otherMass / (selfMass + otherMass) : otherMass) : selfMass;
    const report = { a: handle, b: handles.get(e.body) ?? null, speed, point: [p.x + r.x, p.y + r.y, p.z + r.z], normal, localPoint, localNormal,
      velocity: xyz(body.velocity), spin: xyz(body.angularVelocity), otherMass, impulse: Number.isFinite(reduced) ? speed * reduced : 0,
      surface: e.body.userData?.surface ?? null };
    if (!handle.collisionImpulse) {
      contacts.push(report);
      return;
    }
    const key = pairKey(body, e.body);
    if (!collectingImpulses) {
      world.addEventListener('postStep', collectCollisionImpulses);
      collectingImpulses = true;
    }
    let pair = impactPairs.get(key);
    if (!pair || pair.remaining !== 4) {
      pair = { reports: new Map(), remaining: 4, impulse: 0 };
      impactPairs.set(key, pair);
    }
    report.pair = e.body;
    // The solver can add a separation impulse to correct overlap in a rigid barrier.
    if (e.body.type === CANNON.Body.STATIC) report.maxDeltaV = (1 + e.contact.restitution) * speed;
    pair.reports.set(body, report);
  }

  function collectCollisionImpulses() {
    if (!impactPairs.size) return;
    const dt = exactStep ?? cfg.fixedStep;
    for (const equation of world.contacts) {
      if (!equation.enabled) continue;
      const pair = impactPairs.get(pairKey(equation.bi, equation.bj));
      if (pair) pair.impulse += Math.max(0, equation.multiplier * dt) || 0;
    }
    for (const [key, pair] of impactPairs) {
      for (const [body, report] of pair.reports) {
        if (!alive(report.a)) {
          pair.reports.delete(body);
          continue;
        }
        const onset = pair.remaining === 4;
        if (onset || pair.impulse > 0) contacts.push({
          ...report, speed: onset ? report.speed : 0,
          impulse: pair.impulse || report.impulse, continuation: !onset,
        });
      }
      if (!--pair.remaining || !pair.reports.size) impactPairs.delete(key);
      pair.impulse = 0;
    }
  }

  const adapter = {
    world, CANNON,
    backend: 'cannon',
    capabilities: Object.freeze({ ccd: false, solverIterations: false, centerOfMass: false, inertia: true, hingeLimits: false, solvedContactImpulse: true }),
    get bodyCount() { return handles.size; },
    get jointCount() { return joints.size; },
    get stepping() { return stepping; },

    addBody(shape, mass = 0, pose = {}, { userData = {}, linearDamping = 0.12, angularDamping = 0.18, group, mask, sleepTimeLimit,
      velocity, spin, contacts: report = true, collisionImpulse = false, kinematic = false, inertia, allowSleep, friction } = {}) {
      if (disposed) throw new Error('Cannot add a body to a disposed Cannon world');
      const body = new CANNON.Body({ mass, linearDamping, angularDamping });
      if (allowSleep !== undefined) body.allowSleep = allowSleep;
      if (cfg.sleepSpeedLimit !== undefined) body.sleepSpeedLimit = cfg.sleepSpeedLimit;
      if (kinematic) body.type = CANNON.Body.KINEMATIC;
      // Map per-body surface coefficients to Cannon's multiplicative combination: sqrt(muA * muB).
      body.material = new CANNON.Material({ friction: Math.sqrt(Math.max(0, friction ?? cfg.friction ?? world.defaultContactMaterial.friction)), restitution: -1 });
      if ((sleepTimeLimit ?? cfg.sleepTimeLimit) !== undefined) body.sleepTimeLimit = sleepTimeLimit ?? cfg.sleepTimeLimit;
      if (group !== undefined) body.collisionFilterGroup = group;
      if (mask !== undefined) body.collisionFilterMask = mask;
      const shapes = Array.isArray(shape) ? shape : [shape];
      const terrain = shapes.some(s => s.type === 'trimesh' || s.type === 'heightfield');
      if (terrain && (mass || kinematic)) throw new TypeError('Terrain collision shapes require a static body');
      for (const s of shapes) {
        const offset = new CANNON.Vec3(...vec(s.offset)), rotation = new CANNON.Quaternion(...quat(s.orientation));
        if (s.type === 'capsule') {
          if (s.height > 0) body.addShape(makeShape({ ...s, type: 'cylinder' }), offset, rotation);
          for (const y of s.height > 0 ? [-s.height / 2, s.height / 2] : [0]) {
            const center = rotation.vmult(new CANNON.Vec3(0, y, 0)).vadd(offset);
            body.addShape(new CANNON.Sphere(s.radius), center);
          }
        } else if (s.type === 'heightfield') {
          terrainMesh(s);
          const heights = s.heights ?? s.data;
          const data = Array.from({ length: heights[0].length }, (_, x) => heights.map((_, z) => heights.at(-1 - z)[x]));
          const localRotation = new CANNON.Quaternion();
          localRotation.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), -Math.PI / 2);
          const origin = rotation.vmult(new CANNON.Vec3(0, 0, (heights.length - 1) * (s.elementSize ?? 1))).vadd(offset);
          body.addShape(new CANNON.Heightfield(data, { elementSize: s.elementSize ?? 1 }), origin, rotation.mult(localRotation));
        } else {
          body.addShape(makeShape(s), offset, rotation);
        }
      }
      setPose(body, pose);
      if (velocity) body.velocity.set(...vec(velocity));
      if (spin) body.angularVelocity.set(...vec(spin));
      body.userData = userData;
      const handle = { body, mass, userData, collisionImpulse, inertia, terrain };
      if (inertia && mass && !kinematic) updateInertia(handle);
      if (report) body.addEventListener('collide', e => onCollide(handle, e));
      handles.set(body, handle);
      world.addBody(body);
      return handle;
    },

    pose(handle, out = { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }) {
      const { position: p, quaternion: q } = handle.body;
      out.position[0] = p.x; out.position[1] = p.y; out.position[2] = p.z;
      out.quaternion[0] = q.x; out.quaternion[1] = q.y; out.quaternion[2] = q.z; out.quaternion[3] = q.w;
      return out;
    },

    velocity(handle, out = { linear: [0, 0, 0], angular: [0, 0, 0] }) {
      const { velocity: v, angularVelocity: w } = handle.body;
      out.linear[0] = v.x; out.linear[1] = v.y; out.linear[2] = v.z;
      out.angular[0] = w.x; out.angular[1] = w.y; out.angular[2] = w.z;
      return out;
    },

    /** Kept for release while held; applied now when dynamic (only when it changed by more than a gram). */
    setMass(handle, mass) {
      if (!alive(handle) || handle.terrain) return;
      handle.mass = mass;
      const b = handle.body;
      if (b.type === CANNON.Body.DYNAMIC && Math.abs(b.mass - mass) > 0.001) { b.mass = mass; b.updateMassProperties(); updateInertia(handle); }
    },

    /** Kinematic: teleports to the target pose each call (cannon would integrate a kinematic velocity past it). */
    hold(handle, target) {
      if (!alive(handle) || handle.terrain) return;
      const b = handle.body;
      if (b.type !== CANNON.Body.KINEMATIC) { b.type = CANNON.Body.KINEMATIC; b.mass = 0; b.updateMassProperties(); }
      b.velocity.set(0, 0, 0); b.angularVelocity.set(0, 0, 0);
      setPose(b, target);
      b.wakeUp();
    },

    release(handle, velocity, spin) {
      if (!alive(handle) || handle.terrain) return;
      const b = handle.body;
      b.type = CANNON.Body.DYNAMIC;
      b.mass = handle.mass ?? 0.5;
      b.updateMassProperties();
      updateInertia(handle);
      b.velocity.set(...vec(velocity));
      b.angularVelocity.set(...vec(spin));
      b.wakeUp();
    },

    isHeld: handle => alive(handle) && handle.body.type === CANNON.Body.KINEMATIC,
    isSleeping: handle => alive(handle) && handle.body.sleepState === CANNON.Body.SLEEPING,
    sleep(handle) { if (alive(handle)) handle.body.sleep(); },
    wake(handle) { if (alive(handle)) handle.body.wakeUp(); },

    /** Optional capability: material friction; contact coefficient is the geometric mean of both surfaces. */
    setFriction(handle, coefficient) {
      if (!Number.isFinite(coefficient) || coefficient < 0) throw new RangeError('friction must be finite and nonnegative');
      if (!alive(handle)) return;
      handle.body.material.friction = Math.sqrt(coefficient);
      handle.body.wakeUp();
    },

    applyForce(handle, force, point) {
      if (!alive(handle)) return;
      const body = handle.body;
      const relative = point ? new CANNON.Vec3(...vec(point)).vsub(body.position) : undefined;
      body.applyForce(new CANNON.Vec3(...vec(force)), relative);
    },

    raycast(from, to, { group = -1, mask = -1, ignore, skipBackfaces = true } = {}) {
      const start = new CANNON.Vec3(...vec(from)), end = new CANNON.Vec3(...vec(to));
      const length = start.distanceTo(end);
      if (!length) return null;
      const filter = { collisionFilterGroup: group, collisionFilterMask: mask, skipBackfaces };
      let closest = null;
      function record(hit) {
        if (hit.body === ignore?.body || (closest && hit.distance >= closest.distanceM)) return;
        closest = { handle: handles.get(hit.body) ?? null, point: xyz(hit.hitPointWorld), normal: xyz(hit.hitNormalWorld),
          distanceM: hit.distance, fraction: hit.distance / length, surface: hit.body.userData?.surface ?? null };
      }
      if (ignore) world.raycastAll(start, end, filter, record);
      else {
        const hit = new CANNON.RaycastResult();
        if (world.raycastClosest(start, end, filter, hit)) record(hit);
      }
      return closest;
    },

    applyImpulse(handle, impulse, point) {
      if (!alive(handle)) return;
      const body = handle.body;
      const relative = point ? new CANNON.Vec3(...vec(point)).vsub(body.position) : undefined;
      body.applyImpulse(new CANNON.Vec3(...vec(impulse)), relative);
    },

    // ---- optional ragdoll capability (extensions/hitreact ragdoll-driver.js; not part of the host interface)
    //   addJoint(a, b, { pivotA, pivotB, axisA, axisB, angle, twistAngle, maxForce?, collideConnected? }) -> joint
    //       a cone/twist joint; pivots and axes in each body's local frame, angle = cone half-angle, twistAngle (rad)
    //   removeJoint(joint)
    //   applyTorque(handle, torque) world N·m for the next internal step (call it from onPreStep)
    //   setDamping(handle, linear, angular); onPreStep(cb) -> unsubscribe, cb(fixedStep) before every internal step
    addJoint(a, b, { pivotA, pivotB, axisA, axisB, angle = 0, twistAngle = 0, maxForce = 1e6, collideConnected = false, type = 'coneTwist' } = {}) {
      if (!alive(a) || !alive(b)) return null;
      const v = x => new CANNON.Vec3(...vec(x));
      const opts = { pivotA: v(pivotA), pivotB: v(pivotB), axisA: v(axisA ?? [0, 1, 0]), axisB: v(axisB ?? axisA ?? [0, 1, 0]),
        angle, twistAngle, maxForce, collideConnected };
      let constraint;
      switch (type) {
        case 'coneTwist': constraint = new CANNON.ConeTwistConstraint(a.body, b.body, opts); break;
        case 'hinge':
        case 'hitch': constraint = new CANNON.HingeConstraint(a.body, b.body, opts); break;
        case 'point': constraint = new CANNON.PointToPointConstraint(a.body, opts.pivotA, b.body, opts.pivotB, maxForce); break;
        case 'fixed': constraint = new CANNON.LockConstraint(a.body, b.body, opts); break;
        default: throw new TypeError('Unknown joint type: ' + type);
      }
      constraint.collideConnected = collideConnected;
      world.addConstraint(constraint);
      const joint = { a, b, constraint };
      joints.add(joint);
      return joint;
    },
    removeJoint(joint) {
      if (!joints.delete(joint)) return;
      world.removeConstraint(joint.constraint);
      joint.constraint = null;
    },
    applyTorque(handle, torque) {
      if (!alive(handle)) return;
      const [x, y, z] = vec(torque);
      handle.body.torque.x += x; handle.body.torque.y += y; handle.body.torque.z += z;
    },
    setDamping(handle, linear, angular) {
      if (!alive(handle)) return;
      if (Number.isFinite(linear)) handle.body.linearDamping = linear;
      if (Number.isFinite(angular)) handle.body.angularDamping = angular;
    },
    onPreStep(cb) {
      const listener = () => { try { cb(exactStep ?? cfg.fixedStep); } catch (error) { console.error('Physics preStep listener failed', error); } };
      preStepListeners.add(listener);
      world.addEventListener('preStep', listener);
      return () => { preStepListeners.delete(listener); world.removeEventListener('preStep', listener); };
    },

    onContact(cb) { contactListeners.add(cb); return () => contactListeners.delete(cb); },
    onStep(cb) { stepListeners.add(cb); return () => stepListeners.delete(cb); },

    // Small transient bodies can leave the broadphase and be reused between ticks.
    suspendBody(handle) {
      if (stepping || !alive(handle) || handle.body.world !== world) return false;
      handle.body.sleep();
      world.removeBody(handle.body);
      return true;
    },

    resumeBody(handle, pose, velocity, spin) {
      if (stepping || !alive(handle) || handle.body.world) return false;
      const body = handle.body;
      setPose(body, pose);
      body.velocity.set(...vec(velocity));
      body.angularVelocity.set(...vec(spin));
      body.force.setZero();
      body.torque.setZero();
      body.wakeUp();
      world.addBody(body);
      return true;
    },

    remove(handle) {
      if (!alive(handle)) return;
      const b = handle.body;
      for (const joint of joints) if (joint.a === handle || joint.b === handle) adapter.removeJoint(joint);
      handles.delete(b);
      if (stepping) removals.add(b); else if (b.world === world) world.removeBody(b);
    },

    dispose() {
      if (disposed) return;
      for (const handle of handles.values()) adapter.remove(handle);
      for (const listener of preStepListeners) world.removeEventListener('preStep', listener);
      world.removeEventListener('postStep', collectCollisionImpulses);
      preStepListeners.clear(); contactListeners.clear(); stepListeners.clear();
      impactPairs.clear(); contacts.length = 0;
      disposed = true;
    },

    /** Fixed-step world update; then deferred removals, then contact reports, then onStep listeners. */
    step(dt) { runStep(dt, false); },

    /** One exact world step for games with their own accumulator. Do not mix clocks. */
    stepFixed(dt) { runStep(dt, true); },
  };
  function runStep(dt, exact) {
      if (!Number.isFinite(dt) || dt < 0) throw new RangeError('Physics dt must be finite and nonnegative');
      if (dt === 0 || disposed) return;
      stepping = true;
      exactStep = exact ? dt : null;
      try {
        if (exact) world.step(dt);
        else world.step(cfg.fixedStep, Math.min(dt, cfg.maxDt), cfg.maxSubSteps);
      } finally {
        stepping = false;
        exactStep = null;
        if (collectingImpulses && !impactPairs.size) {
          world.removeEventListener('postStep', collectCollisionImpulses);
          collectingImpulses = false;
        }
        for (const body of removals) world.removeBody(body);
        removals.clear();
      }
      if (contacts.length) {
        const batch = contacts.splice(0);
        for (const c of batch) {
          if (!alive(c.a)) continue; // removed by an earlier report
          for (const cb of [...contactListeners]) {
            try { cb(c); } catch (error) { console.error('Physics contact listener failed', error); }
          }
        }
      }
      for (const cb of [...stepListeners]) {
        try { cb(dt); } catch (error) { console.error('Physics step listener failed', error); }
      }
  }
  return adapter;
}
