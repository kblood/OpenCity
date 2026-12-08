import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Vector3 } from 'three';
import { PLAYER_AVATAR } from '../src/game/avatar-config.js';
import { createCityMelee } from '../src/game/combat/melee.js';
import { createFK, createPose, createSkeleton, fk, fromCanonical, JOINT_INDEX, limitsFor, poseFinite } from '../src/vendor/extensions/anim-graph/index.js';
import { defaultValues, sliderInfluences } from '../src/vendor/extensions/character-cc/vendor/cc/character.js';
import { headsFromSidecar, restGeometry } from '../src/vendor/extensions/humanoid/index.js';
import { createMeleePose, MELEE_TIERS, MOVES } from '../src/vendor/extensions/melee/index.js';

const sidecar = JSON.parse(readFileSync(new URL('../public/avatar-assets/base_body.joints.json', import.meta.url), 'utf8'));
const rigs = {
  player: PLAYER_AVATAR.body,
  pedestrian: { height: -.09, muscle: .25 },
};

for (const [name, body] of Object.entries(rigs)) test(`${name} melee poses keep grounded feet and respect joint limits on all tiers`, () => {
  const rig = restGeometry(headsFromSidecar(sidecar, sliderInfluences({ ...defaultValues(), ...body })));
  const skeleton = createSkeleton(rig), flat = createPose(), { W, P } = createFK();
  const limits = limitsFor(skeleton).view('all');
  const y = joint => P[JOINT_INDEX[joint] * 3 + 1];
  const z = joint => P[JOINT_INDEX[joint] * 3 + 2];
  for (const tier of Object.keys(MELEE_TIERS)) {
    const sample = createMeleePose(rig);
    const check = (phase, state, dt = 1 / 120) => {
      fromCanonical(flat, sample({ joints: {} }, state, dt, tier));
      assert.ok(poseFinite(flat), `${tier} ${phase} must be finite`);
      assert.equal(limits.apply(flat, null, true), 0, `${tier} ${phase} exceeds a joint limit`);
      fk(skeleton, flat, W, P);
      for (const side of ['left', 'right']) for (const end of ['Foot', 'Toes']) {
        const joint = side + end;
        assert.ok(y(joint) >= rig.heads[joint][1] - .001, `${tier} ${phase} sinks the ${joint}`);
      }
    };
    for (const state of [{ ready: true }, { blocking: true }]) {
      check('stance', state, .1);
      assert.ok(z('leftFoot') - z('rightFoot') > .22, `${tier} stance must stagger the feet`);
      for (const side of ['left', 'right']) {
        assert.ok(y(side + 'Hand') > y('head') - .17, `${tier} stance must cover the chin`);
        assert.ok(y(side + 'Hand') - y(side + 'LowerArm') > .14, `${tier} stance must tuck the elbows`);
      }
    }
    check('civilian cover', { covering: true }, .1);
    for (const [kind, { duration }] of Object.entries(MOVES)) {
      for (let t = 0; t <= duration; t += 1 / 120) check(kind, { action: { kind, t } });
    }
    for (let t = 0; t <= MOVES.dodge.duration; t += 1 / 120) check('mirrored dodge', { action: { kind: 'dodge', side: -1, t } });
    for (let frame = 0; frame <= 120; frame++) check('down', { reaction: 'downed', collapse: frame / 120 });
    for (let frame = 0; frame <= 120; frame++) check('get-up', { reaction: 'recovering', collapse: 1 - frame / 120 });
  }
});

test('slow frames keep the ready stance visible after the punch finishes', () => {
  let pose;
  const melee = createCityMelee({
    player: { visual: new Vector3(), viewYaw: 0, setMelee: value => { pose = value; } },
    physics: { raycast: () => null }, vehicles: { trace: () => null },
    pedestrians: () => ({ melee: { nearby: () => [] } }), emit() {},
  });
  for (let frame = 1; frame <= 5; frame++) melee.tick(frame * .5, .25, true, false, frame === 1, false, false);
  assert.equal(melee.stats().move, null);
  assert.equal(pose.ready, true);
  melee.tick(3, .25, true, false, false, false, false);
  assert.equal(pose, null);
});
