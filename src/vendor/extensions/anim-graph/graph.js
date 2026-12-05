// GameSystems anim-graph extension: the per-character animator - layers, masks, actions, IK and tiers in one update.
//
//   base      a state machine (locomotion, stances) - or, while an action plays, the action runner (root motion +
//             contacts); entering and leaving an action is inertialized, so an interrupted action blends back too
//   overrides [{ name, mask, weight, source }] masked layers over the base (a reach-arm while walking, an aiming upper
//             body while running); source = state machine | node | fn(out, dt)
//   additive  procedural deltas (breathing, lean, recoil, flinch) from additive.js, masked and weighted
//   ik        game targets in the character frame: hands/feet (two-bone), look-at, ground-following feet
//   limits    joint limits (limits.js): IK solves inside them (tier.limitIK) and one clamp pass after blending, warp and
//             IK keeps every limited joint (tier.limits: all / limbs / hinges) anatomical; skipped on held frames
// Tiers (tiers.js) switch work off; a far / MINIMAL animator re-evaluates at a capped rate and reports `changed = false`
// on held frames so the binding can skip the skinning upload. Allocation-free per update.
import { createPose, copyPose, blendPose, addPose } from './pose.js';
import { createFK, fk, JOINT_COUNT } from './skeleton.js';
import { solveLimb, lookAt, groundFeet } from './ik.js';
import { createActionRunner } from './action.js';
import { createAdditives } from './additive.js';
import { tierOf, tierAllowsIK } from './tiers.js';
import { MASKS } from './masks.js';
import { clamp } from './math.js';

/**
 * createAnimator({ skeleton, stateMachine, layers, tier, far, additive, limits }) -> animator.
 *   limits: joint limits for this rig (createJointLimits(skel, { overrides }) for per-rig overrides; default the
 *     skeleton's limitsFor(), false = none). animator.setLimits(on) toggles them; with animator.reportLimits = true each
 *     evaluated frame writes every joint's excess before clamping (rad) to animator.limitReport (debug views).
 */
export function createAnimator({ skeleton, stateMachine = null, layers = [], tier = 'HIGH', far = false, additive = true, limits = true }) {
  let T = tierOf(tier), isFar = far;
  const pose = createPose(), layerPose = createPose(), addDelta = createPose(), prev = createPose(), prev2 = createPose();
  const fkState = createFK();
  const runner = createActionRunner(skeleton, { tier: T, limits });
  runner.deferLimits = true;             // the animator clamps once, after its own IK
  const limitReport = new Float32Array(JOINT_COUNT);
  const additives = additive ? createAdditives() : null;
  const L = layers.map(l => ({ mask: MASKS.full, weight: 1, target: l.weight ?? 1, rate: 0, ...l, weight: l.weight ?? 1 }));
  const ikTargets = { leftHand: mk(), rightHand: mk(), leftFoot: mk(), rightFoot: mk() };
  const look = { w: 0, p: new Float32Array(3) }, ground = { w: 0, h: new Float32Array(2) };
  let acc = 0, changed = true, actionOn = false, after = null, lastDt = 1 / 60, evals = 0, held = 0;
  function mk() { return { w: 0, p: new Float32Array(3), pole: null, has: false }; }

  const animator = {
    pose, skeleton, fk: fkState, runner, additives,
    get tier() { return T; }, get changed() { return changed; }, get actionActive() { return actionOn; },
    get stats() { return { evals, held }; },
    // last evaluated frame: how many joints the clamp pass moved and their summed excess (rad)
    limitReport, reportLimits: false, limitsHit: 0, limitExcess: 0,
    setTier(t) { T = tierOf(t); runner.setTier(T); },
    setLimits(on) { runner.setLimits(on); },
    get limitsOn() { return !!runner.limitView; },
    setFar(f) { isFar = !!f; },
    layer(name) { return L.find(l => l.name === name); },
    setLayerWeight(name, w, fade = 0.2) { const l = animator.layer(name); if (l) { l.target = w; l.rate = fade > 0 ? 1 / fade : Infinity; } },
    /** IK target in the character frame (weight 0 disables). */
    setIK(effector, target, weight = 1, pole = null) {
      const k = ikTargets[effector]; k.w = weight; k.has = weight > 0; if (target) k.p.set(target); k.pole = pole;
    },
    lookAt(target, weight = 1) { look.w = weight; if (target) look.p.set(target); },
    /** Ground height under the left/right ankle relative to the character's ground (curbs, slopes). */
    setGround(left, right, weight = 1) { ground.h[0] = left; ground.h[1] = right; ground.w = weight; },
    /** Start an action (action.js runner opts) blended from the current pose. then: state to enter when it ends. */
    playAction(clip, opts = {}) {
      runner.start(clip, { blend: 0.3, ...opts, fromPose: prev, fromPose2: prev2, dt: lastDt });
      actionOn = true; after = opts.then ?? null;
      return runner;
    },
    /** Leave the action now (interrupt or finish) and blend back into the state machine (optionally a given state). */
    stopAction({ state = null, blend = 0.3 } = {}) {
      if (!actionOn) return;
      actionOn = false; runner.cancel();
      if (stateMachine) { if (state) stateMachine.play(state, { blend: 0, mode: 'snap' }); stateMachine.blendFrom(prev, blend * T.blendScale); }
    },
    /** Advance by dt. Returns the animator; read .pose, and while an action plays the world root in runner.position/quaternion. */
    update(dt) {
      const rate = isFar ? T.farRateHz : T.rateHz;
      acc += dt;
      if (rate > 0 && acc < 1 / rate) { changed = false; held++; return animator; }
      const step = rate > 0 ? acc : dt; acc = 0;
      changed = true; evals++;
      // base
      if (actionOn) {
        runner.update(step);
        copyPose(pose, runner.pose);
        if (runner.done && after && stateMachine) animator.stopAction({ state: after });
      } else if (stateMachine) stateMachine.update(step, pose);
      // overrides
      if (T.overrides) for (const l of L) {
        if (l.weight !== l.target) l.weight = l.rate === Infinity ? l.target : l.weight + clamp(l.target - l.weight, -step * l.rate, step * l.rate);
        if (l.weight <= 0) continue;
        if (l.source.update) l.source.update(step, layerPose);
        else if (l.source.evaluate) { l.source.advance?.(step, stateMachine?.params || {}); l.source.evaluate(layerPose); }
        else l.source(layerPose, step);
        if (l.mode === 'additive') addPose(pose, pose, layerPose, l.weight, l.mask); else blendPose(pose, pose, layerPose, l.weight, l.mask);
      }
      if (additives && T.additive) { additives.update(step, addDelta); addPose(pose, pose, addDelta, 1, null); }
      // game IK (the runner already solved its own contacts)
      const needIK = (ground.w > 0 && T.groundFeet) || (look.w > 0 && T.look) || ikTargets.leftHand.has || ikTargets.rightHand.has || ikTargets.leftFoot.has || ikTargets.rightFoot.has;
      if (needIK) {
        fk(skeleton, pose, fkState.W, fkState.P);
        if (ground.w > 0 && T.groundFeet && !actionOn) groundFeet(skeleton, pose, fkState, ground.h, ground.w);
        const lik = runner.limitIK;
        for (const e in ikTargets) { const k = ikTargets[e]; if (k.has && tierAllowsIK(T, e)) solveLimb(skeleton, pose, fkState, e, k.p, 0, k.w, k.pole, 0, null, 0, k.w, lik); }
        if (look.w > 0 && T.look) lookAt(skeleton, pose, fkState, look.p, 0, look.w);
      }
      // joint limits: one clamp pass after blending, additives, warp and IK
      const lv = runner.limitView;
      if (lv) { animator.limitsHit = lv.apply(pose, animator.reportLimits ? limitReport : null); animator.limitExcess = lv.excessSum; }
      else { if (animator.reportLimits) limitReport.fill(0); animator.limitsHit = 0; animator.limitExcess = 0; }
      copyPose(prev2, prev); copyPose(prev, pose); lastDt = step;
      return animator;
    },
  };
  return animator;
}
