// Buoyancy and drag for rigid bodies on any physics adapter (host contract: pose, velocity, applyForce / applyImpulse,
// applyTorque). Many sample points per body, not one plane: each point is a small cube of `volumePerPoint` (m^3) that is
// partly under the moving surface, so a hull rides the waves, lists, pitches and trims by itself.
//
// Call applyPoints before every fixed physics step (forces last one step). It samples the surface for all points in one
// batch (the same function the renderer draws), adds buoyancy and drag (relative to the current) at each point, and hands
// the adapter one total force and one torque. Deterministic for the same poses and world time.
//
// Flooding (createFlooding) is a separate, optional model: air volume that water replaces through inlets, so a car floats
// for a while, then sinks; its events are the hooks a vehicle-damage system listens to.
const EMPTY = Object.freeze([]);

/** Body-local sample points filling a box of half extents [hx, hy, hz] with counts [nx, ny, nz] (>= 1 each). */
export function boxPoints([hx, hy, hz], [nx, ny, nz] = [3, 2, 3], offset = [0, 0, 0]) {
  const points = [];
  const at = (h, n, i) => n === 1 ? 0 : -h + (2 * h * (i + 0.5)) / n;
  for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) {
    points.push([offset[0] + at(hx, nx, i), offset[1] + at(hy, ny, j), offset[2] + at(hz, nz, k)]);
  }
  return points;
}

/** Points along a vertical capsule (characters, ragdoll limbs): `count` points from the bottom to the top. */
export function capsulePoints(height, count = 4, offset = [0, 0, 0]) {
  return Array.from({ length: count }, (_, i) => [offset[0], offset[1] - height / 2 + height * (i + 0.5) / count, offset[2]]);
}

const rotate = (q, v, out) => {
  const [x, y, z, w] = q, [vx, vy, vz] = v;
  const ix = w * vx + y * vz - z * vy, iy = w * vy + z * vx - x * vz, iz = w * vz + x * vy - y * vx, iw = -x * vx - y * vy - z * vz;
  out[0] = ix * w + iw * -x + iy * -z - iz * -y;
  out[1] = iy * w + iw * -y + iz * -x - ix * -z;
  out[2] = iz * w + iw * -z + ix * -y - iy * -x;
  return out;
};

export function createBuoyancy(world, adapter, { gravity = 9.81 } = {}) {
  if (typeof adapter?.pose !== 'function' || typeof adapter?.velocity !== 'function') throw new TypeError('adapter needs pose and velocity');
  if (typeof adapter.applyForce !== 'function' && typeof adapter.applyImpulse !== 'function') throw new TypeError('adapter needs applyForce or applyImpulse');
  const pose = { position: [0, 0, 0], quaternion: [0, 0, 0, 1] };
  const vel = { linear: [0, 0, 0], angular: [0, 0, 0] };
  let xz = new Float32Array(64), surf = new Float32Array(128), world3 = new Float64Array(96);
  const r = [0, 0, 0], flow = [0, 0];
  const wet = new Map();   // key -> boolean, for enter / exit events

  function ensure(count) {
    if (xz.length < count * 2) { xz = new Float32Array(count * 2); surf = new Float32Array(count * 4); world3 = new Float64Array(count * 3); }
  }

  /**
   * points: [[x, y, z], ...] body-local, or a flat Float32Array. Options:
   *   volumePerPoint (m^3, required unless `volumes` is given), volumes (per point), linearDrag (1/s, 0.8),
   *   quadraticDrag (1/m, 0.5), angularDrag (1/s, 0.6), dt (only for the optional clamp with `mass`), mass (kg, optional:
   *   clamps drag so it never reverses a velocity within one step), id (a key for water:enter / water:exit events),
   *   apply (false: compute only). Returns a summary (the object is reused per call).
   */
  const result = { submerged: 0, volume: 0, buoyancy: 0, center: [0, 0, 0], wet: 0, points: 0, depth: -Infinity, surface: NaN, force: [0, 0, 0], torque: [0, 0, 0] };
  function applyPoints(handle, points, {
    volumePerPoint, volumes = null, linearDrag = 0.8, quadraticDrag = 0.5, angularDrag = 0.6, dt = 1 / 120, mass = 0,
    id = undefined, apply = true, density = null, t = world.time,
  } = {}) {
    const flat = ArrayBuffer.isView(points);
    const count = flat ? Math.floor(points.length / 3) : points.length;
    ensure(count);
    adapter.pose(handle, pose);
    adapter.velocity(handle, vel);
    const [px, py, pz] = pose.position;
    for (let i = 0; i < count; i++) {
      const local = flat ? [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]] : points[i];
      rotate(pose.quaternion, local, r);
      world3[i * 3] = px + r[0]; world3[i * 3 + 1] = py + r[1]; world3[i * 3 + 2] = pz + r[2];
      xz[i * 2] = world3[i * 3]; xz[i * 2 + 1] = world3[i * 3 + 2];
    }
    world.sampleSurface(xz.subarray(0, count * 2), t, surf);
    const [vx, vy, vz] = vel.linear, [wx, wy, wz] = vel.angular;
    let fx = 0, fy = 0, fz = 0, tx = 0, ty = 0, tz = 0, vSub = 0, vAll = 0, cx = 0, cy = 0, cz = 0, wetCount = 0;
    let deepest = -Infinity, surfaceSum = 0, radius2 = 0;
    for (let i = 0; i < count; i++) {
      const V = volumes ? volumes[i] : volumePerPoint;
      vAll += V;
      const h = surf[i * 4];
      const x = world3[i * 3], y = world3[i * 3 + 1], z = world3[i * 3 + 2];
      const rx = x - px, ry = y - py, rz = z - pz;
      radius2 += rx * rx + ry * ry + rz * rz;
      if (!(h === h) || !(V > 0)) continue;   // NaN: no water here
      const side = Math.cbrt(V);
      const depth = h - y;
      if (depth > deepest) deepest = depth;
      const f = Math.min(1, Math.max(0, (depth + side / 2) / side));
      if (f <= 0) continue;
      wetCount++;
      surfaceSum += h;
      const body = world.bodyAt(x, z);
      const rho = density ?? body?.density ?? 1000;
      const sub = V * f;
      vSub += sub; cx += x * sub; cy += y * sub; cz += z * sub;
      // Buoyancy along the surface normal's vertical (waves push a little sideways on a slope).
      const lift = rho * gravity * sub;
      let px_ = surf[i * 4 + 1] * lift * 0.25, py_ = lift, pz_ = surf[i * 4 + 3] * lift * 0.25;
      // Drag relative to the water (point velocity minus the current).
      world.getFlow(x, z, flow);
      const ux = vx + (wy * rz - wz * ry) - flow[0], uy = vy + (wz * rx - wx * rz), uz = vz + (wx * ry - wy * rx) - flow[1];
      const speed = Math.hypot(ux, uy, uz);
      const k = rho * sub * (linearDrag + quadraticDrag * speed);
      px_ -= k * ux; py_ -= k * uy; pz_ -= k * uz;
      fx += px_; fy += py_; fz += pz_;
      tx += ry * pz_ - rz * py_; ty += rz * px_ - rx * pz_; tz += rx * py_ - ry * px_;
    }
    // Angular drag from the submerged volume and the body's size.
    if (vSub > 0) {
      const r2 = radius2 / Math.max(1, count);
      const rho = density ?? 1000;
      const c = angularDrag * rho * vSub * r2;
      tx -= c * wx; ty -= c * wy; tz -= c * wz;
    }
    if (mass > 0 && dt > 0) {
      // Never let drag reverse the body's velocity within one step (stiff drag on a light body at a large dt).
      const limit = mass / dt;
      const dragX = fx, dragZ = fz;
      if (Math.abs(dragX) > limit * Math.abs(vx) && Math.sign(dragX) === -Math.sign(vx)) fx = -limit * vx;
      if (Math.abs(dragZ) > limit * Math.abs(vz) && Math.sign(dragZ) === -Math.sign(vz)) fz = -limit * vz;
    }
    result.submerged = vAll > 0 ? vSub / vAll : 0;
    result.volume = vSub;
    result.buoyancy = fy;
    result.points = count;
    result.wet = wetCount;
    result.depth = deepest;
    result.surface = wetCount ? surfaceSum / wetCount : NaN;
    if (vSub > 0) { result.center[0] = cx / vSub; result.center[1] = cy / vSub; result.center[2] = cz / vSub; }
    else { result.center[0] = px; result.center[1] = py; result.center[2] = pz; }
    result.force[0] = fx; result.force[1] = fy; result.force[2] = fz;
    result.torque[0] = tx; result.torque[1] = ty; result.torque[2] = tz;
    if (apply && vSub > 0) {
      if (typeof adapter.applyForce === 'function') {
        adapter.applyForce(handle, result.force);
        if (typeof adapter.applyTorque === 'function') adapter.applyTorque(handle, result.torque);
      } else {
        adapter.applyImpulse(handle, [fx * dt, fy * dt, fz * dt]);
      }
    }
    if (id !== undefined) {
      const was = wet.get(id) ?? false, now = wetCount > 0;
      if (now !== was) {
        wet.set(id, now);
        const event = { id, x: result.center[0], y: result.center[1], z: result.center[2], speed: Math.hypot(vx, vy, vz), vy, volume: vAll };
        if (now) {
          world.emit('water:enter', event);
          const strength = Math.min(4, Math.abs(vy) * Math.cbrt(vAll) * 0.6);
          if (strength > 0.05) world.disturb({ x: result.center[0], z: result.center[2], radius: Math.max(0.6, Math.cbrt(vAll)), strength, kind: 'splash' });
        } else world.emit('water:exit', event);
      }
    }
    return result;
  }

  return {
    applyPoints,
    /** Forget enter / exit state for a key (body removed). */
    forget: id => wet.delete(id),
    isWet: id => wet.get(id) ?? false,
    boxPoints, capsulePoints,
    get adapter() { return adapter; },
    points: EMPTY,
  };
}

/**
 * Flooding: a body's air volume fills through inlets (door seals, windows, a breach) while they are under water, and drains
 * slowly when they are clear. `volume` is the buoyant volume now (solid + air not yet flooded). Events (with `id`):
 *   water:flooding  first water in        water:intake   the intake point went under (engines stall: the damage hook)
 *   water:flooded   flooded > 0.95         water:drained  back to dry
 * step(dt, { inlet: metres the deepest inlet is under (<= 0 clear), intake: metres the intake is under }).
 */
export function createFlooding({ id = null, airVolume, solidVolume = 0, fillS = 22, drainS = 60, leak = 1, emit = () => {} } = {}) {
  if (!(airVolume > 0)) throw new RangeError('airVolume must be positive');
  let flooded = 0, flooding = false, intakeUnder = false, full = false;
  return {
    get flooded() { return flooded; },
    get volume() { return solidVolume + airVolume * (1 - flooded); },
    get intakeUnder() { return intakeUnder; },
    set leak(value) { leak = Math.max(0, Number(value) || 0); },
    get leak() { return leak; },
    step(dt, { inlet = 0, intake = 0 } = {}) {
      if (inlet > 0) {
        // Ingress grows with the head over the inlets (orifice flow ~ sqrt(head)), capped at a full metre.
        flooded = Math.min(1, flooded + dt * leak * Math.sqrt(Math.min(1, inlet)) / fillS);
        if (!flooding) { flooding = true; emit('water:flooding', { id, flooded }); }
      } else if (flooded > 0) {
        flooded = Math.max(0, flooded - dt / drainS);
        if (flooded === 0 && flooding) { flooding = false; full = false; emit('water:drained', { id }); }
      }
      if (!full && flooded > 0.95) { full = true; emit('water:flooded', { id, flooded }); }
      const under = intake > 0;
      if (under && !intakeUnder) emit('water:intake', { id, depth: intake });
      intakeUnder = under;
      return flooded;
    },
    capture: () => ({ flooded, flooding, intakeUnder, full, leak }),
    restore(s) { ({ flooded, flooding, intakeUnder, full, leak } = s); },
  };
}
