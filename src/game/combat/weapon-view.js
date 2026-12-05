import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const MINUS_Z = new THREE.Vector3(0, 0, -1);
const part = ([x, y, z, width, height, length]) =>
  new THREE.BoxGeometry(width, height, length).translate(x, y, z);

// Original desktop silhouettes, in the weapon frame (+Y up, -Z muzzle, +X right). `end` is the muzzle.
const MODELS = [
  { name: 'Kestrel Service', end: [0, 0.05, -0.232], pieces: [
    [0, 0.043, -0.085, 0.060, 0.056, 0.28],
    [0, -0.028, 0.016, 0.052, 0.13, 0.091],
    [0, 0.075, -0.176, 0.022, 0.019, 0.041],
  ] },
  // The stock sits on the bore line and a raised reflex sight carries the sight line 9.5 cm above the butt pad, as on
  // a real carbine: a cheek weld then needs no more neck than a person has (W1 notes section 3.6).
  { name: 'Tern Compact Carbine', end: [0, 0.05, -0.546], pieces: [
    [0, 0.048, -0.13, 0.075, 0.071, 0.43],
    [0, 0.05, -0.42, 0.036, 0.033, 0.24],
    [0, 0.055, 0.18, 0.06, 0.075, 0.27],
    [0, -0.043, 0.012, 0.049, 0.135, 0.076],
    [0, -0.038, -0.193, 0.045, 0.152, 0.105],
    [0, 0.091, -0.13, 0.03, 0.015, 0.3],
    [0, 0.114, -0.04, 0.02, 0.03, 0.04],
    // the sight is an open tube, so the first-person eye looks through it
    [0, 0.1695, -0.04, 0.036, 0.005, 0.1],
    [0, 0.1305, -0.04, 0.036, 0.005, 0.1],
    [-0.0155, 0.15, -0.04, 0.005, 0.044, 0.1],
    [0.0155, 0.15, -0.04, 0.005, 0.044, 0.1],
  ] },
];

/** Merged box geometry of view weapon `index` (0 Kestrel, 1 Tern), weapon frame. The caller owns and disposes it. */
export function weaponGeometry(index) {
  const geometries = MODELS[index].pieces.map(part);
  const geometry = mergeGeometries(geometries);
  for (const piece of geometries) piece.dispose();
  return geometry;
}

function model(parent, index, material) {
  const mesh = new THREE.Mesh(weaponGeometry(index), material);
  const { name } = MODELS[index];
  mesh.name = name;
  mesh.visible = false;
  parent.add(mesh);
  return mesh;
}

// The procedural muzzle marker follows the Nightfall model's local -Z convention and is shared by the shot and VFX.
export function createWeaponView(scene) {
  const root = new THREE.Group();
  root.name = 'Selected weapon';
  scene.add(root);
  const material = new THREE.MeshStandardMaterial({ color: '#22292e', roughness: 0.53, metalness: 0.34 });
  const weapons = MODELS.map(({ end }, index) => ({ mesh: model(root, index, material), end }));
  // A bounded flash and tracer adapted from Nightfall's transient weapon effects.
  const flashGeometry = new THREE.IcosahedronGeometry(1, 0);
  const flashMaterial = new THREE.MeshBasicMaterial({ color: '#ffcb82', toneMapped: false });
  const flash = new THREE.Mesh(flashGeometry, flashMaterial);
  const tracerGeometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  const tracerMaterial = new THREE.LineBasicMaterial({ color: '#f9ce8c', transparent: true, opacity: 0.66 });
  const tracer = new THREE.Line(tracerGeometry, tracerMaterial);
  tracer.frustumCulled = false;
  flash.visible = tracer.visible = false;
  scene.add(flash, tracer);
  const muzzle = new THREE.Vector3();
  const bore = new THREE.Vector3();
  let expires = 0;
  let flashUntil = 0;

  return {
    muzzle,
    place(index, grip, aim, drawn) {
      root.visible = drawn;
      if (!drawn) return;
      root.position.copy(grip);
      root.quaternion.setFromUnitVectors(MINUS_Z, bore.subVectors(aim, grip).normalize());
      weapons.forEach(({ mesh }, i) => { mesh.visible = i === index; });
      muzzle.fromArray(weapons[index].end).applyQuaternion(root.quaternion).add(grip);
    },
    /** W1: place the weapon frame at a world transform (the weapon-pose layer: hand, holster or draw path). */
    placeTransform(index, position, quaternion, drawn) {
      root.visible = drawn;
      if (!drawn) return;
      root.position.copy(position);
      root.quaternion.copy(quaternion);
      weapons.forEach(({ mesh }, i) => { mesh.visible = i === index; });
      muzzle.fromArray(weapons[index].end).applyQuaternion(quaternion).add(position);
    },
    shot(start, end, profile, now, blocked, showTracer) {
      if (blocked) return;
      flash.position.copy(start);
      flash.scale.setScalar(0.046 * profile.flashEnergy);
      flash.visible = true;
      flashUntil = now + profile.flash;
      const positions = tracerGeometry.attributes.position;
      const tail = bore.subVectors(end, start);
      tail.setLength(Math.min(tail.length(), 4));
      tail.add(start);
      positions.setXYZ(0, start.x, start.y, start.z);
      positions.setXYZ(1, tail.x, tail.y, tail.z);
      positions.needsUpdate = true;
      tracer.visible = showTracer;
      expires = now + 0.085;
    },
    tick(now) {
      const changed = flash.visible || tracer.visible;
      if (now >= flashUntil) flash.visible = false;
      if (now >= expires) tracer.visible = false;
      return changed;
    },
    get active() { return flash.visible || tracer.visible; },
    dispose() {
      root.removeFromParent();
      flash.removeFromParent();
      tracer.removeFromParent();
      for (const { mesh } of weapons) mesh.geometry.dispose();
      material.dispose();
      flashGeometry.dispose();
      flashMaterial.dispose();
      tracerGeometry.dispose();
      tracerMaterial.dispose();
    },
  };
}
