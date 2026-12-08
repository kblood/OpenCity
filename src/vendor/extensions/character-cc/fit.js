// GameSystems character-cc extension: where rigid accessories sit on a CharacterCreator character. Source of truth:
// GameSystems/extensions/character-cc.
// Every measurement is taken in the REST pose (atRest) in the character root frame, from skinned vertex positions, so it
// includes every slider. Vertices are chosen by identity from their neutral base positions (hm08, metres, +x the
// character's left, +y up, +z forward; SELECT), then measured where the current body put them. The pure *Of() helpers
// take plain { x, y, z } points, so an asset tool can measure the neutral body with exactly the game's rules.
import * as THREE from 'three';
import { resetPose } from '../humanoid/index.js';

// hm08 neutral joints (base_body.joints.json, game_engine rig) used to pick vertices.
export const NEUTRAL = Object.freeze({
  head: [0, 1.515, 0.044], neck: [0, 1.414, 0.005],
  leftLowerArm: [0.331, 1.14, 0.02], leftHand: [0.453, 1.016, 0.183],
});
const FOREARM = (() => {
  const d = NEUTRAL.leftHand.map((v, i) => v - NEUTRAL.leftLowerArm[i]), l = Math.hypot(...d);
  return { dir: d.map(v => v / l) };
})();
/** Distance along the neutral left forearm from the wrist joint (negative = towards the elbow) and from its axis. */
function forearm(x, y, z) {
  const [hx, hy, hz] = NEUTRAL.leftHand, [dx, dy, dz] = FOREARM.dir;
  const t = (x - hx) * dx + (y - hy) * dy + (z - hz) * dz;
  return { t, r: Math.hypot(x - hx - dx * t, y - hy - dy * t, z - hz - dz * t) };
}

/** Neutral-position vertex selections (x, y, z in metres). */
export const SELECT = Object.freeze({
  head: (x, y) => y > 1.36,
  ear: sign => (x, y, z) => x * sign > 0.068 && y > 1.495 && y < 1.53 && z > 0.015 && z < 0.07,
  wrist: (x, y, z) => { const { t, r } = forearm(x, y, z); return t < -0.03 && t > -0.06 && r < 0.05; },
  wristGarment: (x, y, z) => { const { t, r } = forearm(x, y, z); return t < -0.03 && t > -0.06 && r < 0.065; },
  // The neck column above the trapezius and below the jaw (the neck flares into the shoulders under 1.42 m).
  neck: (x, y, z) => y > 1.42 && y < 1.44 && Math.abs(x) < 0.075 && z > -0.08 && z < 0.09,
});

/** Scalp top (crown point) and head half-width / length from head points; hair points lift and widen it. */
export function crownOf(points, hair = []) {
  if (!points.length) return { top: new THREE.Vector3(0, 1.66, 0.04), halfWidth: 0.0751, length: 0.2 };
  const topY = Math.max(...points.map(p => p.y));
  const crown = points.filter(p => p.y > topY - 0.04);
  const top = new THREE.Vector3(crown.reduce((s, p) => s + p.x, 0) / crown.length, topY, crown.reduce((s, p) => s + p.z, 0) / crown.length);
  const ring = points.filter(p => p.y > topY - 0.1);
  const xs = ring.map(p => p.x), zs = ring.map(p => p.z);
  let halfWidth = (Math.max(...xs) - Math.min(...xs)) / 2;
  const length = Math.max(...zs) - Math.min(...zs);
  const over = hair.filter(p => Math.hypot(p.x - top.x, p.z - top.z) < halfWidth * 1.3 && p.y > topY - 0.1);
  if (over.length) {
    const hairTop = Math.max(...over.map(p => p.y));
    top.y += THREE.MathUtils.clamp(hairTop - topY - 0.004, 0, 0.035);
    const hairXs = over.filter(p => p.y > topY - 0.085 && p.y < topY - 0.06).map(p => p.x);
    if (hairXs.length) halfWidth = Math.max(halfWidth, (Math.max(...hairXs) - Math.min(...hairXs)) / 2 * 0.96);
  }
  return { top, halfWidth, length };
}

/** Midpoint between the eyes, half their distance and the front of the eyeballs, from eye-mesh points. */
export function eyesOf(points) {
  if (!points.length) return { mid: new THREE.Vector3(0, 1.553, 0.118), span: 0.031, front: 0.13 };
  const side = sign => {
    const box = new THREE.Box3().setFromPoints(points.filter(p => Math.sign(p.x) === sign).map(p => new THREE.Vector3(p.x, p.y, p.z)));
    return { center: box.getCenter(new THREE.Vector3()), front: box.max.z };
  };
  const left = side(1), right = side(-1);
  return { mid: left.center.clone().add(right.center).multiplyScalar(0.5), span: (left.center.x - right.center.x) / 2,
    front: Math.max(left.front, right.front) };
}

/** Bottom of an ear lobe from the ear's points. */
export function lobeOf(points, sign) {
  if (!points.length) return new THREE.Vector3(0.075 * sign, 1.503, 0.045);
  const low = Math.min(...points.map(p => p.y));
  const tip = points.filter(p => p.y < low + 0.004);
  return tip.reduce((s, p) => s.add(new THREE.Vector3(p.x, p.y, p.z)), new THREE.Vector3()).multiplyScalar(1 / tip.length);
}

/** Wrist ring: centre 4.5 cm before the hand joint on the elbow-hand axis, and the largest radial distance of points. */
export function wristOf(points, elbow, hand) {
  const a = new THREE.Vector3(elbow.x, elbow.y, elbow.z), b = new THREE.Vector3(hand.x, hand.y, hand.z);
  const axis = b.clone().sub(a).normalize();
  const center = b.clone().addScaledVector(axis, -0.045);
  const radius = points.length ? Math.max(...points.map(p => new THREE.Vector3(p.x, p.y, p.z).sub(center).projectOnPlane(axis).length())) : 0.028;
  return { center, axis, radius };
}

/** Neck base: centre and half-extents to the side (rx) and to the front (rz). */
export function neckOf(points) {
  if (!points.length) return { center: new THREE.Vector3(0, 1.43, 0.028), rx: 0.064, rz: 0.054 };
  const y = points.reduce((s, p) => s + p.y, 0) / points.length;
  const zs = points.map(p => p.z);
  const center = new THREE.Vector3(0, y, (Math.max(...zs) + Math.min(...zs)) / 2);
  return { center, rx: Math.max(...points.map(p => Math.abs(p.x))), rz: Math.max(...zs) - center.z };
}

/** Runs fn() with every bone of the character in its rest pose and the head at full scale, then restores the pose. */
export function atRest(character, fn) {
  const bones = character.body?.skeleton?.bones ?? [];
  const saved = bones.map(bone => [bone.position.clone(), bone.quaternion.clone(), bone.scale.clone()]);
  try {
    if (character.humanoid) resetPose(character.humanoid);
    if (character.headBone) character.headBone.scale.setScalar(1);
    character.root.updateMatrixWorld(true);
    return fn();
  } finally {
    bones.forEach((bone, i) => { bone.position.copy(saved[i][0]); bone.quaternion.copy(saved[i][1]); bone.scale.copy(saved[i][2]); });
    character.root.updateMatrixWorld(true);
  }
}

const picks = new WeakMap();
/** Vertex indices of `mesh` whose neutral position passes `test` (cached per geometry and key). */
function pick(mesh, key, test) {
  let byKey = picks.get(mesh.geometry);
  if (!byKey) picks.set(mesh.geometry, byKey = new Map());
  if (byKey.has(key)) return byKey.get(key);
  const p = mesh.geometry.attributes.position, out = [];
  for (let i = 0; i < p.count; i++) if (test(p.getX(i), p.getY(i), p.getZ(i))) out.push(i);
  byKey.set(key, out);
  return out;
}

/** Skinned positions of the given vertices in the character root frame (call inside atRest). */
function measure(character, mesh, indices) {
  const inverse = new THREE.Matrix4().copy(character.root.matrixWorld).invert();
  const matrix = new THREE.Matrix4().multiplyMatrices(inverse, mesh.matrixWorld), v = new THREE.Vector3();
  return indices.map(i => mesh.getVertexPosition(i, v).applyMatrix4(matrix).clone());
}
const garments = character => character.parts.filter(mesh => mesh.visible && mesh.userData.ccClothing);
const hairMeshes = character => character.parts.filter(mesh => mesh.visible && mesh.userData.pluginHair);
const rootPoint = (character, object, fallback) => {
  if (!object) return new THREE.Vector3(...fallback);
  const inverse = new THREE.Matrix4().copy(character.root.matrixWorld).invert();
  return object.getWorldPosition(new THREE.Vector3()).applyMatrix4(inverse);
};

/** Scalp top and head half-width; with `overHair`, lifted (max 3.5 cm) and widened to the hair under the crown. */
export function measureCrown(character, { overHair = true } = {}) {
  const head = measure(character, character.body, pick(character.body, 'head', SELECT.head));
  const hair = overHair ? hairMeshes(character).flatMap(mesh => measure(character, mesh, pick(mesh, 'head', SELECT.head))) : [];
  return crownOf(head, hair);
}
export function measureEyes(character) {
  const eyes = character.parts.find(mesh => /^Eyes(_\d+)?$/.test(mesh.name));
  return eyesOf(eyes ? measure(character, eyes, pick(eyes, 'all', () => true)) : []);
}
export function measureEars(character) {
  const lobe = sign => lobeOf(measure(character, character.body, pick(character.body, 'ear' + sign, SELECT.ear(sign))), sign);
  return { left: lobe(1), right: lobe(-1) };
}
export function measureWrist(character) {
  const bones = character.humanoid?.bones ?? {};
  const points = [...measure(character, character.body, pick(character.body, 'wrist', SELECT.wrist)),
    ...garments(character).flatMap(mesh => measure(character, mesh, pick(mesh, 'wrist', SELECT.wristGarment)))];
  return wristOf(points, rootPoint(character, bones.leftLowerArm, NEUTRAL.leftLowerArm), rootPoint(character, bones.leftHand, NEUTRAL.leftHand));
}
export function measureNeck(character) {
  return neckOf([...measure(character, character.body, pick(character.body, 'neck', SELECT.neck)),
    ...garments(character).flatMap(mesh => measure(character, mesh, pick(mesh, 'neck', SELECT.neck)))]);
}
