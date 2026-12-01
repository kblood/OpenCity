import * as THREE from 'three';

const RADIUS = 0.26;
const BOOM = 4.65;
export const AIM_SHOULDER = 0.82;
export const AIM_HEIGHT = 1.49;

function boxBounds({ center, size }) {
  const [x, y, z] = center;
  const [a, b, c] = size.map(value => value / 2 + RADIUS);
  return new THREE.Box3(new THREE.Vector3(x - a, y - b, z - c), new THREE.Vector3(x + a, y + b, z + c));
}

export function createFollowCamera(camera, layout) {
  const groups = layout.chunks.map(({ buildings }) => {
    const boxes = buildings.map(boxBounds);
    const bounds = new THREE.Box3();
    for (const box of boxes) bounds.union(box);
    return { boxes, bounds };
  });
  const borders = layout.borders.map(boxBounds);
  const pivot = new THREE.Vector3();
  const target = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const hit = new THREE.Vector3();
  const previous = new THREE.Vector3(Infinity, Infinity, Infinity);
  const ray = new THREE.Ray();
  let prevYaw, prevPitch, prevBoom, prevAim, safe = 0, distance = 0, sweeps = 0, fullLength = 0;
  let chaseSpeed = 0;
  let reset = true;

  function sweep() {
    let nearest = fullLength;
    for (const { boxes, bounds } of groups) {
      if (bounds.containsPoint(pivot) || (ray.intersectBox(bounds, hit) && hit.distanceTo(pivot) < nearest)) {
        for (const box of boxes) {
          if (box.containsPoint(pivot)) return 0.12;
          if (ray.intersectBox(box, hit)) nearest = Math.min(nearest, hit.distanceTo(pivot));
        }
      }
    }
    for (const box of borders) {
      if (box.containsPoint(pivot)) return 0.12;
      if (ray.intersectBox(box, hit)) nearest = Math.min(nearest, hit.distanceTo(pivot));
    }
    return Math.max(0.12, nearest - 0.025);
  }

  return {
    update(position, yaw, pitch, dt, drive = null, aim = false) {
      chaseSpeed = drive ? THREE.MathUtils.lerp(chaseSpeed, Math.min(1, Math.abs(drive.speed) / 26),
        1 - Math.exp(-5 * dt)) : 0;
      const fov = drive ? 59 + 13 * chaseSpeed : aim ? 46 : 59;
      if (camera.fov !== fov) {
        camera.fov = fov;
        camera.updateProjectionMatrix();
      }
      const boom = drive ? 6.7 + 3.2 * chaseSpeed : aim ? 2.45 : BOOM;
      if (drive?.back) yaw += Math.PI;
      const changed = reset || previous.distanceToSquared(position) > 0.000001 ||
        yaw !== prevYaw || pitch !== prevPitch || aim !== prevAim || Math.abs(boom - prevBoom) > 0.001;
      const settling = distance < safe - 0.005;
      sweeps = 0;
      if (!changed && !settling) return;
      if (changed) {
        previous.copy(position);
        prevYaw = yaw;
        prevPitch = pitch;
        prevBoom = boom;
        prevAim = aim;
        const x = Math.sin(yaw);
        const z = Math.cos(yaw);
        const back = Math.cos(pitch) * boom;
        pivot.set(position.x, position.y + (aim ? AIM_HEIGHT : 1.28), position.z);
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
