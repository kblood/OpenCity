import { vec, quat } from './physics.js';
import { terrainMesh } from './physics-shapes.js';

let runtime;
export function preloadJolt() {
  return runtime ??= import('jolt-physics').then(({ default: init }) => init()).catch(error => {
    runtime = undefined;
    throw error;
  });
}

export const JOLT_TIERS = Object.freeze({
  low: Object.freeze({ velocityIterations: 6, positionIterations: 1 }),
  medium: Object.freeze({ velocityIterations: 10, positionIterations: 2 }),
  high: Object.freeze({ velocityIterations: 16, positionIterations: 4 }),
});

const xyz = v => [v.GetX(), v.GetY(), v.GetZ()];
const sub = (a, b) => a.map((n, i) => n - b[i]);
const add = (a, b) => a.map((n, i) => n + b[i]);
const scale = (a, k) => a.map(n => n * k);
const dot = (a, b) => a.reduce((sum, n, i) => sum + n * b[i], 0);
const compatible = (a, b) => Boolean((a.group & b.mask) && (b.group & a.mask));
const pairKey = (a, b) => a < b ? a + ':' + b : b + ':' + a;
const IMPACT_TICKS = 4; // Match the Cannon adapter's impact and continuation window.

export async function createJoltPhysics(options) {
  return createJoltWorld(await preloadJolt(), options);
}

export function createJoltWorld(J, options = {}) {
  const cfg = {
    fixedStep: 1 / 120, maxSubSteps: 8, maxDt: 0.08, contactSpeed: 0.45,
    allowSleep: true, friction: 0.3, restitution: 0,
    baumgarte: 0.12, penetrationSlop: 0.02, maxPenetrationDistance: 0.08,
    ...JOLT_TIERS[options.tier ?? 'medium'], ...options,
  };
  if (!(cfg.fixedStep > 0) || !Number.isFinite(cfg.fixedStep)) throw new RangeError('fixedStep must be finite and positive');
  const activate = J.EActivation_Activate, noActivate = J.EActivation_DontActivate;
  const dynamic = J.EMotionType_Dynamic, kinematic = J.EMotionType_Kinematic, stationary = J.EMotionType_Static;
  const destroy = object => J.destroy(object);
  const nativeVec = v => new J.Vec3(...vec(v));
  const nativePoint = v => new J.RVec3(...vec(v));
  const nativeQuat = q => new J.Quat(...quat(q));
  function using(objects, fn) {
    try { return fn(...objects); } finally { objects.reverse().forEach(destroy); }
  }

  const handles = new Map(), joints = new Set(), suppressed = new Map(), moving = new Map();
  const layerIds = new Map(), layers = [];
  const pre = new Set(), post = new Set(), contactListeners = new Set(), deferred = new Set();
  const contacts = new Map(), recentImpacts = new Map();
  let stepping = false, disposed = false, disposePending = false, accumulator = 0;
  const alive = h => h && handles.get(h.key) === h && !deferred.has(h);
  const layersCompatible = (a, b) => compatible(layers[a], layers[b]);
  function layerFor(group, mask, isStatic) {
    const key = [group, mask, isStatic].join(':');
    if (!layerIds.has(key)) {
      if (layers.length >= 65535) throw new RangeError('Jolt object layer capacity exceeded');
      layerIds.set(key, layers.length);
      layers.push({ group, mask, isStatic });
    }
    return layerIds.get(key);
  }

  const pairs = new J.ObjectLayerPairFilterJS();
  pairs.ShouldCollide = (a, b) => !(layers[a].isStatic && layers[b].isStatic) && layersCompatible(a, b);
  const broad = new J.BroadPhaseLayerInterfaceJS();
  broad.GetNumBroadPhaseLayers = () => 2;
  broad.GetBPLayer = layer => layers[layer].isStatic ? 0 : 1;
  const broadFilter = new J.ObjectVsBroadPhaseLayerFilterJS();
  broadFilter.ShouldCollide = (layer, broadLayer) => !layers[layer].isStatic || broadLayer === 1;
  const settings = new J.JoltSettings();
  settings.mMaxWorkerThreads = 0;
  if (cfg.maxBodies !== undefined) settings.mMaxBodies = cfg.maxBodies;
  if (cfg.maxBodyPairs !== undefined) settings.mMaxBodyPairs = cfg.maxBodyPairs;
  if (cfg.maxContactConstraints !== undefined) settings.mMaxContactConstraints = cfg.maxContactConstraints;
  if (cfg.tempAllocatorSize !== undefined) settings.mTempAllocatorSize = cfg.tempAllocatorSize;
  settings.mObjectLayerPairFilter = pairs;
  settings.mBroadPhaseLayerInterface = broad;
  settings.mObjectVsBroadPhaseLayerFilter = broadFilter;
  const world = using([settings], settings => new J.JoltInterface(settings));
  const system = world.GetPhysicsSystem(), bodies = system.GetBodyInterface();
  using([nativeVec(cfg.gravity ?? [0, -9.81, 0])], gravity => {
    const settings = system.GetPhysicsSettings();
    system.SetGravity(gravity);
    settings.mNumVelocitySteps = cfg.velocityIterations;
    settings.mNumPositionSteps = cfg.positionIterations;
    settings.mAllowSleeping = cfg.allowSleep;
    settings.mBaumgarte = cfg.baumgarte;
    settings.mPenetrationSlop = cfg.penetrationSlop;
    settings.mMaxPenetrationDistance = cfg.maxPenetrationDistance;
    if (cfg.sleepTimeLimit !== undefined) settings.mTimeBeforeSleep = cfg.sleepTimeLimit;
    if (cfg.sleepSpeedLimit !== undefined) settings.mPointVelocitySleepThreshold = cfg.sleepSpeedLimit;
    system.SetPhysicsSettings(settings);
  });

  function createShape(settings) {
    const result = settings.Create();
    if (result.HasError()) throw new TypeError('Invalid Jolt collision shape: ' + result.GetError().c_str());
    const shape = result.Get();
    shape.AddRef();
    return shape;
  }

  const fromSettings = settings => using([settings], createShape);

  function buildShape(s) {
    let shape;
    switch (s.type) {
      case 'box': {
        const half = vec(s.size, [1, 1, 1]).map(n => Math.max(0.001, n / 2));
        shape = using([nativeVec(half)], v => new J.BoxShape(v, Math.min(0.02, ...half.map(n => n / 2))));
        break;
      }
      case 'sphere': shape = new J.SphereShape(s.radius); break;
      case 'capsule': shape = s.height === 0 ? new J.SphereShape(s.radius) : new J.CapsuleShape(s.height / 2, s.radius); break;
      case 'cylinder': {
        const bottom = s.radiusBottom ?? s.radius;
        const bevel = Math.min(0.01, s.height / 4, s.radius / 4, bottom / 4);
        if (bottom !== s.radius) return fromSettings(new J.TaperedCylinderShapeSettings(s.height / 2, s.radius, bottom, bevel));
        shape = new J.CylinderShape(s.height / 2, s.radius, bevel);
        break;
      }
      case 'heightfield':
      case 'trimesh': {
        const { vertices, indices } = terrainMesh(s);
        return using([new J.TriangleList()], triangles => {
          for (let i = 0; i < indices.length; i += 3) {
            const points = indices.slice(i, i + 3).map(index => nativeVec(vertices.slice(3 * index, 3 * index + 3)));
            using(points, (a, b, c) => using([new J.Triangle(a, b, c)], triangle => triangles.push_back(triangle)));
          }
          return fromSettings(new J.MeshShapeSettings(triangles));
        });
      }
      default: throw new TypeError('Unknown physics shape type: ' + s.type);
    }
    shape.AddRef();
    return shape;
  }

  function buildBodyShape(shape, centerOfMass) {
    const shapes = Array.isArray(shape) ? shape : [shape];
    if (!shapes.length) throw new TypeError('A rigid body needs at least one shape');
    let result;
    if (shapes.length === 1 && !shapes[0].orientation && !shapes[0].offset) {
      result = buildShape(shapes[0]);
    } else {
      const compound = new J.StaticCompoundShapeSettings();
      try {
        for (const s of shapes) {
          const child = buildShape(s);
          try {
            using([nativeVec(s.offset), nativeQuat(s.orientation)], (offset, rotation) =>
              compound.AddShapeShape(offset, rotation, child, 0));
          } finally { child.Release(); }
        }
        result = createShape(compound);
      } finally { destroy(compound); }
    }
    if (centerOfMass) {
      const original = result;
      try {
        result = using([nativeVec(sub(vec(centerOfMass), xyz(original.GetCenterOfMass())))], offset =>
          new J.OffsetCenterOfMassShape(original, offset));
        result.AddRef();
      } finally { original.Release(); }
    }
    return result;
  }

  const unlocked = system.GetBodyInterfaceNoLock();
  const massOf = h => h.body.IsDynamic() ? h.mass : Infinity;
  const bodyKey = body => body.GetID().GetIndexAndSequenceNumber();
  const listener = new J.ContactListenerJS();
  const estimate = new J.CollisionEstimationResult();
  listener.OnContactValidate = (ap, bp) => {
    const a = J.wrapPointer(ap, J.Body), b = J.wrapPointer(bp, J.Body);
    return suppressed.has(pairKey(bodyKey(a), bodyKey(b))) ? J.ValidateResult_RejectAllContactsForThisBodyPair : J.ValidateResult_AcceptAllContactsForThisBodyPair;
  };
  listener.OnContactAdded = listener.OnContactPersisted = (ap, bp, mp, sp) => {
    if (!contactListeners.size) return;
    const a = handles.get(bodyKey(J.wrapPointer(ap, J.Body)));
    const b = handles.get(bodyKey(J.wrapPointer(bp, J.Body)));
    if (!a || !b || (!a.contacts && !b.contacts)) return;
    const manifold = J.wrapPointer(mp, J.ContactManifold);
    if (!manifold.mRelativeContactPointsOn1.size()) return;
    const settings = J.wrapPointer(sp, J.ContactSettings);
    const normal = xyz(manifold.mWorldSpaceNormal);
    // The manifold's centroid, not its first point: a flat nose or flank touches along a whole face, and point 0 is one of its
    // corners (a head-on dent would land on a headlamp instead of the middle of the bumper).
    const count = manifold.mRelativeContactPointsOn1.size();
    let pointA = [0, 0, 0], pointB = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      pointA = add(pointA, xyz(manifold.GetWorldSpaceContactPointOn1(i)));
      pointB = add(pointB, xyz(manifold.GetWorldSpaceContactPointOn2(i)));
    }
    pointA = scale(pointA, 1 / count);
    pointB = scale(pointB, 1 / count);
    const speed = using([nativePoint(pointA), nativePoint(pointB)], (pa, pb) =>
      dot(sub(xyz(unlocked.GetPointVelocity(a.body.GetID(), pa)), xyz(unlocked.GetPointVelocity(b.body.GetID(), pb))), normal));
    const key = pairKey(a.key, b.key);
    const estimateImpulse = a.collisionImpulse || b.collisionImpulse;
    if (speed < cfg.contactSpeed && (!estimateImpulse || (!recentImpacts.has(key) && !contacts.has(key)))) return;
    const reduced = 1 / (1 / massOf(a) + 1 / massOf(b));
    let impulse = Number.isFinite(reduced) ? Math.max(0, speed * reduced) : 0;
    if (estimateImpulse) {
      world.sEstimateCollisionResponse(a.body, b.body, manifold, estimate, settings);
      const impulses = estimate.mContactImpulse;
      let total = 0;
      for (let i = 0; i < impulses.size(); i++) total += impulses.at(i);
      if (total > 0) impulse = total;
      if (!(impulse > 0)) return;
    }
    function report(self, other, point, normal) {
      const inverse = self.body.GetRotation().Conjugated();
      return using([nativeVec(sub(point, xyz(self.body.GetPosition()))), nativeVec(normal)], (relative, n) => ({
        a: self, b: other, speed, point, normal,
        localPoint: xyz(inverse.MulVec3(relative)),
        localNormal: xyz(inverse.MulVec3(n)),
        velocity: xyz(self.body.GetLinearVelocity()), spin: xyz(self.body.GetAngularVelocity()),
        otherMass: massOf(other), impulse, pair: other, surface: other.userData.surface ?? null,
        ...(estimateImpulse && other.body.IsStatic() ? { maxDeltaV: (1 + cfg.restitution) * speed } : {}),
      }));
    }
    const previous = contacts.get(key);
    const reports = previous?.speed >= speed ? previous.reports : [
      ...(a.contacts ? [report(a, b, pointA, normal)] : []),
      ...(b.contacts ? [report(b, a, pointB, scale(normal, -1))] : []),
    ];
    contacts.set(key, {
      reports, speed: Math.max(previous?.speed ?? 0, speed),
      impulse: estimateImpulse ? (previous?.impulse ?? 0) + impulse : reports[0].impulse,
      estimateImpulse,
    });
  };
  listener.OnContactRemoved = () => {};
  system.SetContactListener(listener);

  const ray = new J.RRayCast(), raySettings = new J.RayCastSettings();
  const rayCollector = new J.CastRayClosestHitCollisionCollector(), rayBroad = new J.BroadPhaseLayerFilter();
  const rayLayer = new J.ObjectLayerFilterJS(), rayBody = new J.BodyFilterJS(), rayShape = new J.ShapeFilter();
  let query, ignored;
  rayLayer.ShouldCollide = layer => compatible(query, layers[layer]);
  rayBody.ShouldCollide = id => J.wrapPointer(id, J.BodyID).GetIndexAndSequenceNumber() !== ignored;
  rayBody.ShouldCollideLocked = ptr => bodyKey(J.wrapPointer(ptr, J.Body)) !== ignored;
  const narrow = system.GetNarrowPhaseQuery();

  function velocity(h, linear, angular) {
    using([nativeVec(linear), nativeVec(angular)], (v, w) => bodies.SetLinearAndAngularVelocity(h.body.GetID(), v, w));
  }
  function changeMotion(h, type) {
    bodies.SetMotionType(h.body.GetID(), type, h.added ? activate : noActivate);
    bodies.SetObjectLayer(h.body.GetID(), layerFor(h.group, h.mask, type === stationary));
  }
  function setMassProperties(h) {
    const motion = h.body.GetMotionProperties();
    const properties = h.body.GetShape().GetMassProperties();
    properties.ScaleToMass(h.mass);
    motion.SetMassProperties(J.EAllowedDOFs_All, properties);
    if (h.inertia) using([nativeVec(vec(h.inertia).map(value => value > 0 ? 1 / value : 0)), nativeQuat()],
      (inverseInertia, rotation) => motion.SetInverseInertia(inverseInertia, rotation));
  }
  function apply(h, method, value, point) {
    if (!alive(h) || !h.added || !h.body.IsDynamic()) return;
    const args = [nativeVec(value)];
    if (point) args.push(nativePoint(point));
    // AddForce/AddTorque overloads take a mandatory EActivation; without it a 3-arg call
    // resolves to AddForce(id, force, activation) and silently drops the point (no torque).
    const activation = method === 'AddImpulse' ? [] : [activate];
    using(args, (...args) => bodies[method](h.body.GetID(), ...args, ...activation));
  }
  function setPose(h, target) {
    using([nativePoint(target.position ?? xyz(h.body.GetPosition())), nativeQuat(target.quaternion ?? adapter.pose(h).quaternion)],
      (p, q) => bodies.SetPositionAndRotation(h.body.GetID(), p, q, h.added && !h.body.IsStatic() ? activate : noActivate));
  }

  const adapter = {
    backend: 'jolt',
    capabilities: Object.freeze({ ccd: true, solverIterations: true, centerOfMass: true, inertia: true, hingeLimits: true, solvedContactImpulse: false }),
    get stepping() { return stepping; },
    get bodyCount() { return handles.size; },
    setCollisionMask(h, mask) {
      if (!alive(h) || h.mask === mask) return;
      h.mask = mask;
      bodies.SetObjectLayer(h.body.GetID(), layerFor(h.group, mask, h.body.IsStatic()));
      bodies.InvalidateContactCache(h.body.GetID());
    },
    setVelocity(h, linear, angular) {
      if (alive(h) && !h.body.IsStatic()) velocity(h, linear, angular);
    },
    setWorldQuality({ tier, sleepSpeedLimit, ccdSpeedThreshold }) {
      const { velocityIterations, positionIterations } = JOLT_TIERS[tier];
      const settings = system.GetPhysicsSettings();
      settings.mNumVelocitySteps = velocityIterations;
      settings.mNumPositionSteps = positionIterations;
      settings.mPointVelocitySleepThreshold = sleepSpeedLimit;
      system.SetPhysicsSettings(settings);
      cfg.ccdSpeedThreshold = ccdSpeedThreshold;
      if (ccdSpeedThreshold === undefined) {
        for (const h of handles.values()) {
          if (h.forceCCD || h.motionQuality === J.EMotionQuality_Discrete) continue;
          bodies.SetMotionQuality(h.body.GetID(), J.EMotionQuality_Discrete);
          h.motionQuality = J.EMotionQuality_Discrete;
        }
      }
    },
    get jointCount() { return joints.size; },
    addBody(shape, mass = 0, pose = {}, opts = {}) {
      if (disposed || stepping) throw new Error('Cannot add a body to a disposed or stepping Jolt world');
      const terrain = [shape].flat().some(s => s.type === 'trimesh' || s.type === 'heightfield');
      if (terrain && (mass || opts.kinematic)) throw new TypeError('Terrain collision shapes require a static body');
      // Contract: the body origin is pose.position and (like Cannon) the centre of mass unless overridden.
      // Jolt would otherwise use the volumetric centroid of compound/offset shapes.
      const dynamicBody = mass > 0 && !opts.kinematic && !terrain;
      const collider = buildBodyShape(shape, opts.centerOfMass ?? (dynamicBody ? [0, 0, 0] : undefined));
      const type = opts.kinematic ? kinematic : mass ? dynamic : stationary;
      const group = opts.group ?? 1, mask = opts.mask ?? -1;
      try {
        return using([nativePoint(pose.position), nativeQuat(pose.quaternion)], (p, q) => {
          const creation = new J.BodyCreationSettings(collider, p, q, type, layerFor(group, mask, type === stationary));
          return using([creation, nativeVec(opts.velocity), nativeVec(opts.spin)], (desc, v, w) => {
            desc.mAllowDynamicOrKinematic = !terrain;
            desc.mAllowSleeping = opts.allowSleep ?? cfg.allowSleep;
            desc.mLinearDamping = opts.linearDamping ?? 0.12;
            desc.mAngularDamping = opts.angularDamping ?? 0.18;
            desc.mFriction = opts.friction ?? cfg.friction;
            desc.mRestitution = cfg.restitution;
            if (opts.fixedRotation) {
              desc.mAllowedDOFs = J.EAllowedDOFs_TranslationX | J.EAllowedDOFs_TranslationY | J.EAllowedDOFs_TranslationZ;
            }
            desc.mLinearVelocity = v;
            desc.mAngularVelocity = w;
            desc.mMotionQuality = opts.ccd ? J.EMotionQuality_LinearCast : J.EMotionQuality_Discrete;
            if (mass > 0) {
              desc.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
              desc.mMassPropertiesOverride.mMass = mass;
            }
            const body = bodies.CreateBody(desc);
            if (!J.getPointer(body)) throw new Error('Jolt body capacity exceeded');
            const h = { body, key: bodyKey(body), mass, group, mask, terrain, added: true, userData: opts.userData ?? {},
              contacts: opts.contacts ?? true, collisionImpulse: opts.collisionImpulse, inertia: opts.inertia,
              motionQuality: desc.mMotionQuality, forceCCD: opts.ccd };
            handles.set(h.key, h);
            if (type === dynamic && opts.inertia) setMassProperties(h);
            if (opts.solverIterations && type !== stationary) adapter.setSolverIterations(h, opts.solverIterations);
            bodies.AddBody(body.GetID(), type === stationary ? noActivate : activate);
            return h;
          });
        });
      } finally { collider.Release(); }
    },
    pose(h, out = { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }) {
      if (h.removed) {
        for (let i = 0; i < 3; i++) out.position[i] = h.removed.pose.position[i];
        for (let i = 0; i < 4; i++) out.quaternion[i] = h.removed.pose.quaternion[i];
        return out;
      }
      const p = h.body.GetPosition(), q = h.body.GetRotation();
      out.position[0] = p.GetX(); out.position[1] = p.GetY(); out.position[2] = p.GetZ();
      out.quaternion[0] = q.GetX(); out.quaternion[1] = q.GetY(); out.quaternion[2] = q.GetZ(); out.quaternion[3] = q.GetW();
      return out;
    },
    velocity(h, out = { linear: [0, 0, 0], angular: [0, 0, 0] }) {
      if (h.removed) {
        for (let i = 0; i < 3; i++) out.linear[i] = h.removed.velocity.linear[i];
        for (let i = 0; i < 3; i++) out.angular[i] = h.removed.velocity.angular[i];
        return out;
      }
      const v = h.body.GetLinearVelocity(), w = h.body.GetAngularVelocity();
      out.linear[0] = v.GetX(); out.linear[1] = v.GetY(); out.linear[2] = v.GetZ();
      out.angular[0] = w.GetX(); out.angular[1] = w.GetY(); out.angular[2] = w.GetZ();
      return out;
    },
    setMass(h, mass) {
      if (!alive(h) || mass === h.mass || h.terrain) return;
      h.mass = mass;
      if (h.body.IsDynamic() && mass > 0) setMassProperties(h);
    },
    hold(h, target) {
      if (!alive(h) || h.terrain) return;
      if (!h.body.IsKinematic()) changeMotion(h, kinematic);
      velocity(h);
      const current = adapter.pose(h);
      moving.set(h, { position: vec(target.position ?? current.position), quaternion: quat(target.quaternion ?? current.quaternion) });
    },
    release(h, linear, angular) {
      if (!alive(h) || h.terrain) return;
      if (moving.has(h)) setPose(h, moving.get(h));
      moving.delete(h);
      if (!(h.mass > 0)) h.mass = 0.5;
      changeMotion(h, dynamic);
      setMassProperties(h);
      velocity(h, linear, angular);
    },
    isHeld: h => alive(h) && h.body.IsKinematic(),
    isSleeping: h => alive(h) && h.body.IsDynamic() && !h.body.IsActive(),
    sleep(h) {
      if (alive(h) && h.added && h.body.IsDynamic()) {
        velocity(h);
        bodies.DeactivateBody(h.body.GetID());
      }
    },
    wake(h) {
      if (alive(h) && h.added && !h.body.IsStatic()) bodies.ActivateBody(h.body.GetID());
    },
    setCCD(h, enabled) {
      if (alive(h) && !h.terrain) bodies.SetMotionQuality(h.body.GetID(), enabled ? J.EMotionQuality_LinearCast : J.EMotionQuality_Discrete);
    },
    setSolverIterations(h, { velocity = 0, position = 0 } = {}) {
      if (!alive(h) || h.body.IsStatic()) return;
      const motion = h.body.GetMotionProperties();
      motion.SetNumVelocityStepsOverride(velocity);
      motion.SetNumPositionStepsOverride(position);
    },
    setFriction(h, coefficient) {
      if (!Number.isFinite(coefficient) || coefficient < 0) throw new RangeError('friction must be finite and nonnegative');
      if (alive(h)) { h.body.SetFriction(coefficient); adapter.wake(h); }
    },
    setDamping(h, linear, angular) {
      if (!alive(h) || h.body.IsStatic()) return;
      const motion = h.body.GetMotionProperties();
      if (Number.isFinite(linear)) motion.SetLinearDamping(linear);
      if (Number.isFinite(angular)) motion.SetAngularDamping(angular);
    },
    applyForce: (h, force, point) => apply(h, 'AddForce', force, point),
    applyImpulse: (h, impulse, point) => apply(h, 'AddImpulse', impulse, point),
    applyTorque: (h, torque) => apply(h, 'AddTorque', torque),
    raycast(from, to, { group = -1, mask = -1, ignore, skipBackfaces = true } = {}) {
      if (disposed) return null;
      const start = vec(from), direction = sub(vec(to), start), length = Math.hypot(...direction);
      if (!length) return null;
      query = { group, mask };
      ignored = ignore?.key;
      return using([nativePoint(start), nativeVec(direction)], (origin, delta) => {
        ray.mOrigin = origin;
        ray.mDirection = delta;
        raySettings.SetBackFaceMode(skipBackfaces ? J.EBackFaceMode_IgnoreBackFaces : J.EBackFaceMode_CollideWithBackFaces);
        raySettings.mTreatConvexAsSolid = false;
        rayCollector.Reset();
        narrow.CastRay(ray, raySettings, rayCollector, rayBroad, rayLayer, rayBody, rayShape);
        if (!rayCollector.HadHit()) return null;
        const hit = rayCollector.mHit, fraction = hit.mFraction;
        const h = handles.get(hit.mBodyID.GetIndexAndSequenceNumber());
        const point = start.map((n, i) => n + fraction * direction[i]);
        const normal = using([nativePoint(point)], p => xyz(h.body.GetWorldSpaceSurfaceNormal(hit.mSubShapeID2, p)));
        return { handle: h, point, normal, fraction, distanceM: fraction * length, surface: h.userData.surface ?? null };
      });
    },
    onPreStep: cb => subscribe(pre, cb),
    onContact: cb => subscribe(contactListeners, cb),
    onStep: cb => subscribe(post, cb),
    suspendBody(h) {
      if (stepping || !alive(h) || !h.added || [...joints].some(j => j.a === h || j.b === h)) return false;
      moving.delete(h);
      bodies.RemoveBody(h.body.GetID());
      h.added = false;
      return true;
    },
    resumeBody(h, pose = {}, linear, angular) {
      if (stepping || !alive(h) || h.added) return false;
      setPose(h, pose);
      velocity(h, linear, angular);
      if (h.body.IsDynamic()) { h.body.ResetForce(); h.body.ResetTorque(); }
      bodies.AddBody(h.body.GetID(), h.body.IsStatic() ? noActivate : activate);
      h.added = true;
      return true;
    },
    remove(h) {
      if (!alive(h)) return;
      if (stepping) deferred.add(h);
      else removeBody(h);
    },
    addJoint(a, b, opts = {}) {
      if (!alive(a) || !alive(b) || !a.added || !b.added || stepping || a === b) return null;
      const requested = opts.type ?? 'coneTwist';
      const type = requested === 'coneTwist' && opts.twistAngle >= Math.PI ? 'cone' : requested;
      const constructors = { hinge: J.HingeConstraintSettings, hitch: J.HingeConstraintSettings,
        point: J.PointConstraintSettings, fixed: J.FixedConstraintSettings, cone: J.ConeConstraintSettings,
        coneTwist: J.SwingTwistConstraintSettings };
      if (!Object.hasOwn(constructors, type)) throw new TypeError('Unknown joint type: ' + type);
      const settings = new constructors[type]();
      const axisA = vec(opts.axisA ?? [0, 1, 0]), axisB = vec(opts.axisB ?? axisA);
      const perp = v => {
        const perpendicular = Math.abs(v[0]) < 0.8 ? [0, v[2], -v[1]] : [-v[2], 0, v[0]];
        return scale(perpendicular, 1 / Math.hypot(...perpendicular));
      };
      const axes = [axisA, axisB].map(axis => scale(axis, 1 / Math.hypot(...axis)));
      const constraint = using([settings,
        nativePoint(sub(vec(opts.pivotA), xyz(a.body.GetShape().GetCenterOfMass()))),
        nativePoint(sub(vec(opts.pivotB), xyz(b.body.GetShape().GetCenterOfMass()))),
        nativeVec(axes[0]), nativeVec(axes[1]), nativeVec(perp(axes[0])), nativeVec(perp(axes[1]))],
      (s, p1, p2, ax, bx, nx, ny) => {
        s.mSpace = J.EConstraintSpace_LocalToBodyCOM;
        s.mPoint1 = p1; s.mPoint2 = p2;
        if (type === 'fixed' && !opts.pivotA && !opts.pivotB) {
          s.mSpace = J.EConstraintSpace_WorldSpace;
          s.mAutoDetectPoint = true;
        } else if (type === 'hinge' || type === 'hitch') {
          s.mHingeAxis1 = ax; s.mHingeAxis2 = bx;
          s.mNormalAxis1 = nx; s.mNormalAxis2 = ny;
          s.mLimitsMin = opts.minAngle ?? -Math.PI;
          s.mLimitsMax = opts.maxAngle ?? Math.PI;
        } else if (type === 'cone') {
          s.mTwistAxis1 = ax; s.mTwistAxis2 = bx;
          s.mHalfConeAngle = opts.angle ?? 0;
        } else if (type === 'coneTwist') {
          s.mTwistAxis1 = ax; s.mTwistAxis2 = bx;
          s.mPlaneAxis1 = nx; s.mPlaneAxis2 = ny;
          s.mNormalHalfConeAngle = s.mPlaneHalfConeAngle = opts.angle ?? 0;
          s.mTwistMinAngle = -(opts.twistAngle ?? 0);
          s.mTwistMaxAngle = opts.twistAngle ?? 0;
        }
        return s.Create(a.body, b.body);
      });
      system.AddConstraint(constraint);
      const key = opts.collideConnected ? null : pairKey(a.key, b.key);
      const joint = { a, b, constraint, key };
      joints.add(joint);
      if (key) {
        suppressed.set(key, (suppressed.get(key) ?? 0) + 1);
        bodies.InvalidateContactCache(a.body.GetID());
        bodies.InvalidateContactCache(b.body.GetID());
      }
      adapter.wake(a); adapter.wake(b);
      return joint;
    },
    removeJoint(joint) {
      if (stepping) throw new Error('Cannot remove a joint during a physics substep');
      if (!joints.delete(joint)) return;
      const pointer = J.getPointer(joint.constraint);
      system.RemoveConstraint(joint.constraint);
      delete J.getCache(J.TwoBodyConstraint)[pointer];
      joint.constraint = null;
      const count = suppressed.get(joint.key);
      if (count === 1) suppressed.delete(joint.key);
      else if (count > 1) suppressed.set(joint.key, count - 1);
    },
    step: dt => runStep(dt, false),
    stepFixed: dt => runStep(dt, true),
    dispose() {
      if (disposed) return;
      if (stepping) { disposePending = true; return; }
      for (const h of handles.values()) removeBody(h);
      system.SetContactListener(null);
      [ray, raySettings, rayCollector, rayBroad, rayLayer, rayBody, rayShape, listener, estimate, world].forEach(destroy);
      pre.clear(); post.clear(); contactListeners.clear(); contacts.clear();
      disposed = true;
    },
  };
  function subscribe(set, cb) {
    if (!disposed) set.add(cb);
    return () => set.delete(cb);
  }
  function notify(listeners, value) {
    for (const cb of [...listeners]) {
      try { cb(value); } catch (error) { console.error('Physics listener failed', error); }
    }
  }
  function removeBody(h) {
    for (const joint of joints) {
      if (joint.a === h || joint.b === h) adapter.removeJoint(joint);
    }
    moving.delete(h);
    handles.delete(h.key);
    const id = h.body.GetID();
    if (h.added) bodies.RemoveBody(id);
    h.removed = { pose: adapter.pose(h), velocity: adapter.velocity(h) };
    const pointer = J.getPointer(h.body);
    bodies.DestroyBody(id);
    delete J.getCache(J.Body)[pointer];
  }
  function substep(dt, reports, impacts) {
    notify(pre, dt);
    if (cfg.ccdSpeedThreshold !== undefined) {
      const thresholdSquared = cfg.ccdSpeedThreshold ** 2;
      for (const h of handles.values()) {
        if (h.forceCCD || !h.added || !h.body.IsDynamic() || !h.body.IsActive()) continue;
        const fast = h.body.GetLinearVelocity().LengthSq() >= thresholdSquared;
        const quality = fast ? J.EMotionQuality_LinearCast : J.EMotionQuality_Discrete;
        if (h.motionQuality === quality) continue;
        bodies.SetMotionQuality(h.body.GetID(), quality);
        h.motionQuality = quality;
      }
    }
    for (const [h, target] of moving) {
      if (alive(h) && h.added) using([nativePoint(target.position), nativeQuat(target.quaternion)], (p, q) =>
        bodies.MoveKinematic(h.body.GetID(), p, q, dt));
    }
    world.Step(dt, 1);
    for (const h of moving.keys()) if (alive(h)) velocity(h);
    moving.clear();
    for (const [key, contact] of contacts) {
      if (!contact.estimateImpulse) {
        reports.push(...contact.reports);
        continue;
      }
      let pair = recentImpacts.get(key);
      const onset = !pair;
      if (onset) {
        if (contact.speed < cfg.contactSpeed) continue;
        pair = { remaining: IMPACT_TICKS };
        recentImpacts.set(key, pair);
      }
      const previous = impacts.get(pair);
      if (previous) {
        previous.impulse += contact.impulse;
        if (previous.speed < contact.speed) {
          previous.speed = contact.speed;
          previous.reports = contact.reports;
        }
      } else {
        impacts.set(pair, { ...contact, continuation: !onset });
      }
    }
    contacts.clear();
    for (const [key, pair] of recentImpacts) {
      if (--pair.remaining === 0) recentImpacts.delete(key);
    }
  }
  function runStep(dt, exact) {
    if (!Number.isFinite(dt) || dt < 0) throw new RangeError('Physics dt must be finite and nonnegative');
    if (!dt || disposed) return;
    if (stepping) throw new Error('Physics stepping is already in progress');
    const reports = [];
    const impacts = new Map();
    stepping = true;
    try {
      if (exact) substep(dt, reports, impacts);
      else {
        accumulator += Math.min(dt, cfg.maxDt);
        let count = 0;
        while (accumulator >= cfg.fixedStep && count < cfg.maxSubSteps) {
          substep(cfg.fixedStep, reports, impacts);
          accumulator -= cfg.fixedStep;
          count++;
        }
        accumulator %= cfg.fixedStep;
      }
    } finally {
      stepping = false;
      for (const h of deferred) removeBody(h);
      deferred.clear();
      if (disposePending) adapter.dispose();
    }
    for (const impact of impacts.values()) {
      const { continuation } = impact;
      for (const report of impact.reports) reports.push({
        ...report, speed: continuation ? 0 : report.speed, impulse: impact.impulse, continuation,
      });
    }
    for (const report of reports) if (alive(report.a)) notify(contactListeners, report);
    notify(post, dt);
  }
  return adapter;
}
