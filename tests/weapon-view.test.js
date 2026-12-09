// W2: the held weapon view and its pose descriptors (W1's weapon-pose layer), without a GPU or the GLBs.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { weaponDescriptor } from '../src/vendor/extensions/weapon-pose/index.js';
import { INDEX } from '../src/game/combat/arsenal.js';
import { VIEW_SOCKETS } from '../src/game/combat/weapon-pose.js';
import { createWeaponView } from '../src/game/combat/weapon-view.js';

const firearms = INDEX.catalog.weapons.filter(weapon => weapon.firearm);

test('place() keeps the weapon upright: -Z on the aim point, +Y up, no roll, grip socket on the hand', () => {
  const scene = new THREE.Scene();
  const view = createWeaponView(scene, { fetchJSON: async () => null });
  const root = scene.getObjectByName('Selected weapon');
  const grip = new THREE.Vector3(3, 1.3, -7);
  for (const aim of [[3, 1.3, -27], [-12, 4, -7], [10, -1, 5], [3.2, 9, -9]]) {
    const target = new THREE.Vector3(...aim);
    view.place('tern', grip, target, true);
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(root.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(root.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(root.quaternion);
    // the old shortest-arc rotation rolled long guns upside down when aiming behind or to the side
    assert.ok(forward.dot(target.clone().sub(grip).normalize()) > 0.9999, `-Z on the aim point (${aim})`);
    assert.ok(up.y > 0, `+Y stays up (${aim}): ${up.y}`);
    assert.ok(Math.abs(right.y) < 1e-6, `no roll (${aim}): right.y ${right.y}`);
    const socket = new THREE.Vector3(...VIEW_SOCKETS.tern.attach_grip_primary).applyMatrix4(root.matrixWorld);
    assert.ok(socket.distanceTo(grip) < 1e-6, `grip socket on the hand (${aim})`);
  }
  view.dispose();
});

test('every firearm gets a pose descriptor from the view sockets, rebuilt when its parts change', () => {
  const view = createWeaponView(new THREE.Scene(), { fetchJSON: async () => null });
  for (const weapon of firearms) {
    const sockets = view.sockets(weapon.id);
    assert.ok(sockets.attach_grip_primary, `${weapon.id} has a grip socket`);
    const desc = weaponDescriptor({ ...weapon, reload: weapon.firearm.reload }, sockets);
    assert.equal(desc.id, weapon.id);
    assert.equal(desc.melee, false, `${weapon.id} poses as a firearm`);
    assert.equal(desc.long, !['pistol', 'revolver'].includes(weapon.animClass), `${weapon.id} (${weapon.animClass}) long gun`);
    assert.ok(desc.muzzle.every(Number.isFinite), `${weapon.id} muzzle`);
  }
  const before = view.revision('corvid');
  view.configure('corvid', { optic: 'scope4' }, 'factory');
  assert.notEqual(view.revision('corvid'), before, 'a build change moves the revision');
  view.dispose();
});

test('placeTransform puts the weapon frame on the pose transform and the muzzle on the stand-in end', () => {
  const view = createWeaponView(new THREE.Scene(), { fetchJSON: async () => null });
  const position = new THREE.Vector3(1, 1.4, 2);
  const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1, 0.7, 0));
  view.placeTransform('kestrel', position, quaternion, true);
  const expected = new THREE.Vector3(...VIEW_SOCKETS.kestrel.attach_muzzle).applyQuaternion(quaternion).add(position);
  assert.ok(view.muzzle.distanceTo(expected) < 1e-6);
  assert.equal(view.current, 'kestrel');
  view.placeTransform('kestrel', position, quaternion, false);
  assert.equal(view.current, null);
  view.dispose();
});
