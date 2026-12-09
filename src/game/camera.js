import * as THREE from 'three';
import { OBB } from 'three/addons/math/OBB.js';

const RADIUS = 0.26;
const BOOM = 4.65;
export const AIM_SHOULDER = 0.82;
// An optic of magnification `zoom` narrows the aiming field of view so distant objects look `zoom` times larger.
export const zoomedFov = (fov, zoom = 1) => zoom > 1 ?
  THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov) / 2) / zoom)) : fov;
export const AIM_HEIGHT = 1.49;

export const VEHICLE_ORBIT = Object.freeze({
  sensitivity: 0.0025,
  neutralPitch: 0.19,
  minPitch: -0.15,
  maxPitch: 0.65,
  stoppedDelayMs: 3000,
  fastDelayMs: 1500,
  fastSpeed: 12,
  stoppedRate: 4,
  fastRate: 7,
  lookBackReturnRate: 10,
  epsilon: 0.002,
});

const wrapYaw = yaw => THREE.MathUtils.euclideanModulo(yaw + Math.PI, 2 * Math.PI) - Math.PI;

export function createVehicleOrbit() {
  const { sensitivity, neutralPitch, minPitch, maxPitch, stoppedDelayMs, fastDelayMs, fastSpeed,
    stoppedRate, fastRate, lookBackReturnRate, epsilon } = VEHICLE_ORBIT;
  let yaw = 0, pitch = neutralPitch;
  let viewYaw = 0, viewPitch = neutralPitch;
  let lastLook = -Infinity, lastUpdate, backSince;
  let recentering = false, returning = false, wakeAt = Infinity;

  function display(nextYaw, nextPitch) {
    const changed = viewYaw !== nextYaw || viewPitch !== nextPitch;
    viewYaw = nextYaw;
    viewPitch = nextPitch;
    return changed;
  }

  return {
    update(now, speed, { x, y }, back) {
      const previousUpdate = lastUpdate ?? now;
      lastUpdate = now;
      wakeAt = Infinity;
      if (back) {
        backSince ??= now;
        return display(Math.PI, neutralPitch);
      }

      if (backSince !== undefined) {
        lastLook += now - backSince;
        backSince = undefined;
        returning = true;
      }
      if (x || y) {
        yaw = wrapYaw(yaw - x * sensitivity);
        pitch = THREE.MathUtils.clamp(pitch + y * sensitivity, minPitch, maxPitch);
        lastLook = now;
        recentering = false;
      }

      if (yaw || pitch !== neutralPitch) {
        const speedRatio = Math.min(1, Math.abs(speed) / fastSpeed);
        const deadline = lastLook + THREE.MathUtils.lerp(stoppedDelayMs, fastDelayMs, speedRatio);
        if (recentering || now >= deadline) {
          const start = recentering ? previousUpdate : Math.max(previousUpdate, deadline);
          const dt = Math.min(0.1, (now - start) / 1000);
          const decay = Math.exp(-THREE.MathUtils.lerp(stoppedRate, fastRate, speedRatio) * dt);
          yaw *= decay;
          pitch = neutralPitch + (pitch - neutralPitch) * decay;
          if (Math.abs(yaw) <= epsilon) yaw = 0;
          if (Math.abs(pitch - neutralPitch) <= epsilon) pitch = neutralPitch;
          recentering = yaw !== 0 || pitch !== neutralPitch;
        } else wakeAt = deadline;
      }

      if (returning) {
        const dt = Math.min(0.1, (now - previousUpdate) / 1000);
        const yawError = wrapYaw(yaw - viewYaw);
        const pitchError = pitch - viewPitch;
        const blend = 1 - Math.exp(-lookBackReturnRate * dt);
        returning = Math.abs(yawError) > epsilon || Math.abs(pitchError) > epsilon;
        if (returning) return display(wrapYaw(viewYaw + yawError * blend), viewPitch + pitchError * blend);
      }
      return display(yaw, pitch);
    },
    reset() {
      yaw = 0;
      pitch = neutralPitch;
      lastLook = -Infinity;
      lastUpdate = backSince = undefined;
      recentering = returning = false;
      wakeAt = Infinity;
      return display(yaw, pitch);
    },
    get yaw() { return viewYaw; },
    get pitch() { return viewPitch; },
    get animating() { return backSince === undefined && (recentering || returning); },
    get wakeAt() { return wakeAt; },
  };
}

function boxBounds({ center, size, orientation }) {
  const [x, y, z] = center;
  const [a, b, c] = size.map(value => value / 2 + RADIUS);
  const bounds = new THREE.Box3(new THREE.Vector3(-a, -b, -c), new THREE.Vector3(a, b, c));
  if (!orientation) return { bounds: bounds.translate(new THREE.Vector3(x, y, z)) };
  const matrix = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().fromArray(orientation));
  const box = new OBB(new THREE.Vector3(x, y, z), new THREE.Vector3(a, b, c), new THREE.Matrix3().setFromMatrix4(matrix));
  return { bounds: bounds.applyMatrix4(matrix.setPosition(x, y, z)), box };
}

export function createFollowCamera(camera, layout) {
  const groups = layout.chunks.map(tile => {
    const entries = tile.buildings.map(boxBounds);
    const bounds = new THREE.Box3();
    for (const entry of entries) bounds.union(entry.bounds);
    return { tile, entries, bounds };
  });
  const borders = layout.borders.map(entry => boxBounds(entry).bounds);
  const pivot = new THREE.Vector3();
  const target = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const hit = new THREE.Vector3();
  const previous = new THREE.Vector3(Infinity, Infinity, Infinity);
  const ray = new THREE.Ray();
  let prevYaw, prevPitch, prevBoom, prevAim, prevLift, safe = 0, distance = 0, sweeps = 0, fullLength = 0;
  let chaseSpeed = 0;
  let reset = true;
  let cabin = null, prevCabin = null;

  // A camera inside a vehicle (a bus or train passenger) stays inside its cabin: `cabin` is { x, y, z, yaw, min, max } with the box
  // in the vehicle's frame (x across, z along). Returns how far the ray from the pivot runs before it leaves the box, or Infinity
  // when the pivot is not inside it (then nothing is clamped).
  function cabinReach() {
    if (!cabin) return Infinity;
    const cos = Math.cos(cabin.yaw), sin = Math.sin(cabin.yaw);
    const wx = pivot.x - cabin.x, wz = pivot.z - cabin.z;
    const p = [wx * cos - wz * sin, pivot.y - cabin.y, wx * sin + wz * cos];
    const d = [ray.direction.x * cos - ray.direction.z * sin, ray.direction.y, ray.direction.x * sin + ray.direction.z * cos];
    let reach = Infinity;
    for (let i = 0; i < 3; i++) {
      if (p[i] < cabin.min[i] || p[i] > cabin.max[i]) return Infinity;
      if (d[i] > 1e-6) reach = Math.min(reach, (cabin.max[i] - p[i]) / d[i]);
      else if (d[i] < -1e-6) reach = Math.min(reach, (cabin.min[i] - p[i]) / d[i]);
    }
    return Math.max(0.12, reach - 0.12);
  }

  function sweep() {
    let nearest = fullLength;
    for (const { tile, entries, bounds } of groups) {
      if (tile.active === false) continue;
      if (bounds.containsPoint(pivot) || (ray.intersectBox(bounds, hit) && hit.distanceTo(pivot) < nearest)) {
        for (const { box, bounds } of entries) {
          if (box) {
            if (box.containsPoint(pivot)) return 0.12;
            if (box.intersectRay(ray, hit)) nearest = Math.min(nearest, hit.distanceTo(pivot));
            continue;
          }
          if (bounds.containsPoint(pivot)) return 0.12;
          if (ray.intersectBox(bounds, hit)) nearest = Math.min(nearest, hit.distanceTo(pivot));
        }
      }
    }
    for (const box of borders) {
      if (box.containsPoint(pivot)) return 0.12;
      if (ray.intersectBox(box, hit)) nearest = Math.min(nearest, hit.distanceTo(pivot));
    }
    return Math.min(Math.max(0.12, nearest - 0.025), cabinReach());
  }

  return {
    update(position, yaw, pitch, dt, drive = null, aim = false, framing = null, baseFov = 59, reducedMotion = false, zoom = 1) {
      chaseSpeed = drive ? THREE.MathUtils.lerp(chaseSpeed, Math.min(1, Math.abs(drive.speed) / 26),
        1 - Math.exp(-5 * dt)) : 0;
      const fov = drive ? baseFov + (reducedMotion ? 0 : 13 * chaseSpeed) : aim ? zoomedFov(baseFov - 13, zoom) : baseFov;
      if (camera.fov !== fov) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
      const boom = drive ? (6.7 + 3.2 * chaseSpeed) * (framing?.boom ?? 1) : aim ? 2.45 : BOOM;
      cabin = framing?.cabin ?? null;
      const cabinMoved = cabin !== prevCabin && (!cabin || !prevCabin || cabin.x !== prevCabin.x || cabin.z !== prevCabin.z || cabin.yaw !== prevCabin.yaw);
      prevCabin = cabin;
      const changed = reset || previous.distanceToSquared(position) > 0.000001 || cabinMoved ||
        yaw !== prevYaw || pitch !== prevPitch || aim !== prevAim || Math.abs(boom - prevBoom) > 0.001 || prevLift !== framing?.lift;
      const settling = distance < safe - 0.005;
      sweeps = 0;
      if (!changed && !settling) return;
      if (changed) {
        previous.copy(position);
        prevYaw = yaw;
        prevPitch = pitch;
        prevBoom = boom;
        prevAim = aim;
        prevLift = framing?.lift;
        const x = Math.sin(yaw);
        const z = Math.cos(yaw);
        const back = Math.cos(pitch) * boom;
        pivot.set(position.x, position.y + (aim ? AIM_HEIGHT : 1.28 + (framing?.lift ?? 0)), position.z);
        const shoulder = drive ? 0 : aim ? AIM_SHOULDER : 0.82;
        offset.set(-x * back - z * shoulder, Math.sin(pitch) * boom + (aim ? 0 : 0.38), -z * back + x * shoulder);
        fullLength = offset.length();
        ray.set(pivot, offset.normalize());
        safe = sweep();
        sweeps = 1;
        const ahead = drive ? 1.55 : 0.65;
        const lean = drive ? 0 : 0.47;
        target.set(pivot.x - z * lean + x * ahead, pivot.y + 0.08, pivot.z + x * lean + z * ahead);
      }
      if (reset || distance > safe) distance = safe;
      else distance = THREE.MathUtils.lerp(distance, safe, 1 - Math.exp(-13 * dt));
      reset = false;
      ray.at(distance, camera.position);
      if (aim) {
        target.copy(camera.position).add(hit.set(Math.sin(yaw) * Math.cos(pitch),
          -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)));
      }
      camera.lookAt(target);
    },
    reset() { reset = true; },
    get settling() { return distance < safe - 0.005; },
    get sweeps() { return sweeps; },
    get distance() { return distance; },
    get obstructed() { return safe < fullLength - 0.08; },
  };
}
