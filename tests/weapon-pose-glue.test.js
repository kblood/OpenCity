// W1: the OpenCity glue for the weapon-pose layer (src/game/combat/weapon-pose.js). The box weapons map onto pose
// descriptors, and the player's layer turns into a world transform that aims the view's muzzle at the camera's aim point.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { PLAYER_AVATAR } from '../src/game/avatar-config.js';
import { WEAPONS } from '../src/game/combat/profiles.js';
import { createPlayerWeaponPose, viewDescriptors, VIEW_SOCKETS } from '../src/game/combat/weapon-pose.js';
import { createWeaponView } from '../src/game/combat/weapon-view.js';
import { prepareRig } from '../src/vendor/extensions/avatar/rigdata.js';
import { defaultValues, sliderInfluences } from '../src/vendor/extensions/character-cc/vendor/cc/character.js';
import { headsFromSidecar } from '../src/vendor/extensions/humanoid/index.js';

const sidecar = JSON.parse(readFileSync(new URL('../public/avatar-assets/base_body.joints.json', import.meta.url), 'utf8'));
const rig = prepareRig(headsFromSidecar(sidecar, sliderInfluences({ ...defaultValues(), ...PLAYER_AVATAR.body })));
const descriptors = viewDescriptors(WEAPONS);

/** A player root like player.js: yaw about +Y at a world position, the character root under it at the origin. */
function playerRoot(position, yaw) {
  const root = new THREE.Group();
  root.position.fromArray(position);
  root.rotation.y = yaw;
  const character = new THREE.Group();
  root.add(character);
  return character;
}
const toLocal = (character, world) => character.worldToLocal(new THREE.Vector3().fromArray(world)).toArray();

test('view weapons map onto pose classes with their own sockets', () => {
  const [kestrel, tern] = descriptors;
  assert.equal(kestrel.cls, 'pistol');
  assert.equal(tern.cls, 'rifle');
  for (const key of ['grip', 'support', 'stock', 'sightRear', 'sightFront', 'muzzle', 'magWell']) {
    assert.ok(!tern.fallbacks.includes(key), `tern ${key} comes from VIEW_SOCKETS`);
  }
  assert.deepEqual([...kestrel.muzzle], VIEW_SOCKETS.kestrel.attach_muzzle);
  assert.equal(tern.reload, WEAPONS[1].reload);
});

test('the posed view muzzle points at the aim point in world space', () => {
  const view = createWeaponView(new THREE.Scene());
  for (const desc of descriptors) for (const yaw of [0, 2.2]) {
    const character = playerRoot([12, 0.3, -40], yaw);
    const layer = createPlayerWeaponPose(rig, { tier: 'MEDIUM' });
    layer.select(desc);
    const target = new THREE.Vector3(...character.localToWorld(new THREE.Vector3(0.6, 1.5, 14)).toArray());
    let out;
    for (let i = 0; i < 90; i++) out = layer.update(null, { mode: 'ads', aim: toLocal(character, target.toArray()) }, 1 / 60);
    assert.ok(layer.drawn && out.ready, `${desc.id} is drawn after 1.5 s`);
    // the Tern's sight line sits where a real neck can reach it: the butt stays in the shoulder pocket (rubric R5)
    if (desc.long) assert.ok(out.stats.stockGap <= 0.04, `${desc.id} stock ${out.stats.stockGap.toFixed(3)} m off the pocket`);
    const world = layer.toWorld(character);
    view.placeTransform(desc.id, world.position, world.quaternion, true);
    // the view muzzle (weapon-view `end`) and the layer's muzzle agree
    assert.ok(view.muzzle.distanceTo(world.muzzle) < 0.01, `${desc.id} view muzzle ${view.muzzle.distanceTo(world.muzzle)} m off`);
    const along = new THREE.Vector3(0, 0, -1).applyQuaternion(world.quaternion);
    const toTarget = target.clone().sub(world.muzzle).normalize();
    const error = Math.acos(Math.min(1, along.dot(toTarget))) * 180 / Math.PI;
    assert.ok(error < 1.5, `${desc.id} yaw ${yaw}: muzzle ${error.toFixed(2)} degrees off the aim point`);
    assert.ok(world.direction.dot(toTarget) > Math.cos(1.5 * Math.PI / 180));
  }
  view.dispose();
});

test('draw gates the trigger, recoil and reload run, holster clears the layer', () => {
  const layer = createPlayerWeaponPose(rig, { tier: 'LOW' });
  layer.select(descriptors[0]);
  // before any update: an idle player on LOW / MINIMAL gets frames only while the layer is busy
  assert.equal(layer.busy, true, 'a draw asks for frames before its first update');
  layer.update(null, { mode: 'carry' }, 1 / 60);
  assert.equal(layer.drawn, false, 'still drawing on the first frame');
  assert.equal(layer.busy, true);
  for (let i = 0; i < 60; i++) layer.update(null, { mode: 'ads' }, 1 / 60);
  assert.equal(layer.drawn, true);
  assert.equal(layer.fire(), true);
  assert.equal(layer.busy, true, 'recoil keeps frames coming');
  assert.equal(layer.reload({ empty: true, duration: WEAPONS[0].reload }), true);
  const events = [];
  for (let i = 0; i < 90; i++) events.push(...layer.update(null, { mode: 'carry' }, 1 / 60).events);
  assert.ok(events.includes('reloaded') && events.includes('rack'), events.join());
  layer.select(null);
  assert.equal(layer.busy, true, 'a holster asks for frames before its first update');
  for (let i = 0; i < 60; i++) layer.update(null, { mode: 'carry' }, 1 / 60);
  assert.equal(layer.active, false);
  assert.equal(layer.busy, false);
});

test('an idle player animated only while the layer is busy ends the draw with both hands on the gun', () => {
  // LOW and MINIMAL do not animate an idle player: frames stop the first time busy reads false
  for (const tier of ['LOW', 'MINIMAL']) {
    for (const desc of descriptors) {
      const layer = createPlayerWeaponPose(rig, { tier });
      layer.select(desc);
      let o = null, frames = 0;
      while (layer.busy && frames < 300) { o = layer.update(null, { mode: 'carry' }, 1 / 60); frames++; }
      assert.ok(frames < 300 && layer.drawn, `${tier} ${desc.id}: the draw ends`);
      assert.ok(Math.max(...o.stats.palmGap) <= 0.015, `${tier} ${desc.id}: palms ${[...o.stats.palmGap]}`);
    }
  }
});

test('officers draw on alert, aim the pistol at the guard brain aim point, flash on fire and holster when calm', async () => {
  const { createOfficerWeapons } = await import('../src/game/combat/officer-weapons.js');
  const weapons = createOfficerWeapons();
  const intent = { hasAim: false, hasLook: false, mode: 'patrol', gait: 'walk', aim: { x: 0, y: 0, z: 0 }, look: { x: 0, y: 0, z: 0 } };
  const character = playerRoot([-5, 0.2, 30], 0.7);
  const actor = { id: 'officer-test', rig, character: { root: character }, guard: { intent } };
  const frame = (now, free = true) => weapons.pose(actor, { joints: {} }, 1 / 30, now, free);
  assert.equal(frame(0), null, 'a calm officer holds no weapon');
  // alert, then aiming at a point 12 m ahead of the officer
  const target = character.localToWorld(new THREE.Vector3(-0.8, 1.4, 12));
  Object.assign(intent, { hasLook: true, mode: 'engage', look: { x: target.x, y: target.y, z: target.z } });
  let now = 0;
  for (; now < 1; now += 1 / 30) frame(now);
  Object.assign(intent, { hasAim: true, aim: { x: target.x, y: target.y, z: target.z } });
  for (; now < 2; now += 1 / 30) assert.ok(frame(now));
  const s = actor.officerWeapon;
  assert.ok(s.mesh.visible && s.wp.out.ready);
  const muzzle = character.localToWorld(new THREE.Vector3().fromArray(s.wp.out.muzzle.position));
  const along = new THREE.Vector3().fromArray(s.wp.out.muzzle.direction).applyQuaternion(character.getWorldQuaternion(new THREE.Quaternion()));
  const error = along.angleTo(target.clone().sub(muzzle)) * 180 / Math.PI;
  assert.ok(error < 1.5, `officer muzzle ${error.toFixed(2)} degrees off`);
  const aimed = weapons.stats();
  assert.deepEqual(aimed.aiming, ['officer-test']);
  assert.ok(aimed.palmGap <= 0.015 && aimed.palmGapBlending === 0, `officer palms ${aimed.palmGap}`);
  // running off and stopping to aim again: the pistol goes one-handed and back, so the support hand lets go and takes
  // hold; mid-blend it counts as blending, never as a hand off the gun
  let settled = 0, blending = 0;
  const watch = () => { const st = weapons.stats(); settled = Math.max(settled, st.palmGap); blending = Math.max(blending, st.palmGapBlending); };
  Object.assign(intent, { hasAim: false, gait: 'run' });
  for (const end = now + 1; now < end; now += 1 / 30) { frame(now); watch(); }
  Object.assign(intent, { hasAim: true, gait: 'walk' });
  for (const end = now + 1; now < end; now += 1 / 30) { frame(now); watch(); }
  assert.ok(settled <= 0.015, `settled palms ${settled}`);
  assert.ok(blending > 0.015, `the grip change shows up as blending (${blending})`);
  assert.ok(weapons.stats().palmGap <= 0.015 && weapons.stats().palmGapBlending === 0, 'both hands back on once aiming again');
  weapons.action(actor, { type: 'fire' }, now);
  frame(now + 0.01);
  assert.ok(s.flash.visible, 'muzzle flash on the shot');
  assert.equal(weapons.stats().held, 1);
  // a hit reaction owns the body: the pistol hides, the layer keeps its state
  assert.equal(frame(now + 0.02, false), null);
  assert.equal(s.mesh.visible, false);
  // calm for longer than the hold: holstered
  Object.assign(intent, { hasAim: false, hasLook: false, mode: 'patrol' });
  for (const end = now + 8; now < end; now += 1 / 30) frame(now);
  assert.equal(s.wp.weapon, null);
  assert.equal(s.mesh.visible, false);
  // recycled into a civilian
  actor.guard = null;
  assert.equal(frame(now), null);
  weapons.dispose();
});
