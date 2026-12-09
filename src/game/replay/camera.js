import * as THREE from 'three';
import { OBB } from 'three/addons/math/OBB.js';

const RANGE = 24;
const RADIUS = .19;
const ORBIT_YAW = Math.PI * .72;
const Z = new THREE.Vector3(0, 0, 1);
const clamp = THREE.MathUtils.clamp;

export function createCaptureCamera(camera, layout, liveCamera, focus, replay) {
  const ray = new THREE.Ray();
  const hit = new THREE.Vector3();
  const desired = new THREE.Vector3();
  const pivot = new THREE.Vector3();
  const movement = new THREE.Vector3();
  const right = new THREE.Vector3();
  const orientation = new THREE.Euler(0, 0, 0, 'YXZ');
  const origin = focus.clone().add(new THREE.Vector3(0, 1.15, 0));
  const groups = layout.chunks.map(({ buildings, surfaces }) => [...buildings, ...surfaces])
    .concat([layout.borders]).filter(boxes => boxes.length).map(boxes => {
      const bounds = new THREE.Box3();
      const matrix = new THREE.Matrix4(), rotation = new THREE.Quaternion();
      return { bounds, solids: boxes.map(({ center, size, orientation }) => {
        const halfSize = new THREE.Vector3().fromArray(size).multiplyScalar(.5).addScalar(RADIUS);
        const at = new THREE.Vector3().fromArray(center);
        if (orientation) rotation.fromArray(orientation);
        else rotation.identity();
        matrix.makeRotationFromQuaternion(rotation);
        bounds.union(new THREE.Box3(halfSize.clone().negate(), halfSize.clone()).applyMatrix4(matrix).translate(at));
        return new OBB(at, halfSize, new THREE.Matrix3().setFromMatrix4(matrix));
      }) };
    });
  let mode = replay ? 'orbit' : 'free';
  let yaw = ORBIT_YAW, pitch = .32, distance = 6.3;
  let freeYaw, freePitch;

  function freeFromLive() {
    camera.position.copy(liveCamera.position);
    orientation.setFromQuaternion(liveCamera.quaternion);
    freeYaw = orientation.y;
    freePitch = orientation.x;
  }
  freeFromLive();

  function sweep(from, to) {
    ray.origin.copy(from);
    ray.direction.subVectors(to, from);
    const length = ray.direction.length();
    if (length < .00001) return to;
    ray.direction.multiplyScalar(1 / length);
    let nearest = length;
    for (const { bounds, solids } of groups) {
      if (!bounds.containsPoint(from) && (!ray.intersectBox(bounds, hit) || hit.distanceTo(from) >= nearest)) continue;
      for (const solid of solids) {
        if (solid.intersectRay(ray, hit)) nearest = Math.min(nearest, hit.distanceTo(from));
      }
    }
    if (nearest < length) ray.at(Math.max(0, nearest - .035), to);
    return to;
  }

  return {
    get mode() { return mode; },
    select(next) {
      if (next === 'free' && mode !== 'free') {
        orientation.setFromQuaternion(camera.quaternion);
        freeYaw = orientation.y;
        freePitch = orientation.x;
      }
      if (next === 'chase' && mode !== 'chase') {
        yaw = ORBIT_YAW;
        pitch = .24;
      }
      mode = next;
    },
    drag(dx, dy) {
      if (mode === 'free') {
        freeYaw -= dx * .005;
        freePitch = clamp(freePitch - dy * .005, -1.51, 1.51);
      } else {
        yaw -= dx * .006;
        pitch = clamp(pitch + dy * .005, -.08, 1.51);
      }
    },
    zoom(delta) { distance = clamp(distance * Math.exp(delta * .0014), 2.45, 16); },
    update(focus, heading, speed, keys, dt, roll) {
      if (mode === 'free') {
        if (replay) origin.copy(focus).setY(focus.y + 1.15);
        camera.quaternion.setFromEuler(orientation.set(freePitch, freeYaw, 0, 'YXZ'));
        const forward = Number(keys.has('KeyW')) - Number(keys.has('KeyS'));
        const across = Number(keys.has('KeyD')) - Number(keys.has('KeyA'));
        const up = Number(keys.has('KeyE')) - Number(keys.has('KeyQ'));
        movement.set(0, 0, -forward).applyQuaternion(camera.quaternion);
        right.set(across, 0, 0).applyQuaternion(camera.quaternion);
        movement.add(right);
        movement.y += up;
        movement.clampLength(0, 1).multiplyScalar(dt * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 12 : 4.5));
        desired.copy(camera.position).add(movement);
        desired.sub(origin).clampLength(0, RANGE).add(origin);
        desired.y = Math.max(.23, desired.y);
        sweep(camera.position, desired);
        camera.position.copy(desired);
      } else {
        pivot.set(focus.x, focus.y + 1.03, focus.z);
        const angle = mode === 'chase' ? heading + Math.PI + yaw - ORBIT_YAW : yaw;
        const radius = mode === 'chase' ? distance + Math.min(3, speed * .09) : distance;
        desired.set(Math.sin(angle) * radius * Math.cos(pitch), Math.sin(pitch) * radius,
          Math.cos(angle) * radius * Math.cos(pitch)).add(pivot);
        desired.y = Math.max(.23, desired.y);
        camera.position.copy(sweep(pivot, desired));
        camera.lookAt(pivot);
      }
      if (roll) camera.rotateOnAxis(Z, roll * Math.PI / 180);
    },
    reset() { freeFromLive(); },
  };
}
