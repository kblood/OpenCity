import * as THREE from 'three';

const RADIUS = 0.26;
const BOOM = 4.65;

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
  let prevYaw, prevPitch, safe = 0, distance = 0, sweeps = 0, fullLength = 0;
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
    update(position, yaw, pitch, dt) {
      const changed = reset || previous.distanceToSquared(position) > 0.000001 || yaw !== prevYaw || pitch !== prevPitch;
      const settling = distance < safe - 0.005;
      sweeps = 0;
      if (!changed && !settling) return;
      if (changed) {
        previous.copy(position);
        prevYaw = yaw;
        prevPitch = pitch;
        const x = Math.sin(yaw);
        const z = Math.cos(yaw);
        const back = Math.cos(pitch) * BOOM;
        pivot.set(position.x, position.y + 1.28, position.z);
        offset.set(-x * back - z * 0.82, Math.sin(pitch) * BOOM + 0.38, -z * back + x * 0.82);
        fullLength = offset.length();
        ray.set(pivot, offset.normalize());
        safe = sweep();
        sweeps = 1;
        target.set(pivot.x - z * 0.47 + x * 0.65, pivot.y + 0.08, pivot.z + x * 0.47 + z * 0.65);
      }
      if (reset || distance > safe) distance = safe;
      else distance = THREE.MathUtils.lerp(distance, safe, 1 - Math.exp(-13 * dt));
      reset = false;
      ray.at(distance, camera.position);
      camera.lookAt(target);
    },
    reset() { reset = true; },
    get settling() { return distance < safe - 0.005; },
    get sweeps() { return sweeps; },
    get distance() { return distance; },
    get obstructed() { return safe < fullLength - 0.08; },
  };
}
