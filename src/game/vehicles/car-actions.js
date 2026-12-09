// Car entry, exit and carjack actions on the GameSystems anim-graph (B1). An actor wraps one CharacterCreator character:
// an anim-graph skeleton measured from its rest heads, a locomotion state machine (idle/walk, for the short approach to the
// door), an animator whose action runner plays the baked vehicle clips (vehicle-actions.js: enter, seated idle, exit,
// carjack pair) warped onto the car's interaction anchors (export/vehicles/*.anchors.json). The car's world transform is the
// action frame, read every update, so a rolling car carries the action. Clips are authored for a -X door (all OpenCity
// drivers sit at -X, right-hand drive); seats whose door is on +X play the mirrored bake.
// B11 (moving cars): the locomotion blend also runs (idle / walk / run, feet matched to the ground speed) so the actor can
// sprint alongside a rolling car, and while a running clip's `legs` curve is up the legs come from that same blend at
// the root's WORLD ground speed (the action frame carries the root with the car), so the feet do not slide on the road.
import * as AG from '../../vendor/extensions/anim-graph/index.js';
import { prepareRig } from '../../vendor/extensions/avatar/rigdata.js';
import { CLIPS, makeContext } from '../../vendor/extensions/avatar/clips.js';
import { createVehicleAnchors } from '../../vendor/extensions/vehicle/anchors.js';
import aster from '../../vendor/vehicles/aster_sedan.anchors.json' with { type: 'json' };
import vireo from '../../vendor/vehicles/vireo_coupe.anchors.json' with { type: 'json' };
import mote from '../../vendor/vehicles/mote_hatch.anchors.json' with { type: 'json' };
import halden from '../../vendor/vehicles/halden_suv.anchors.json' with { type: 'json' };
import tolvan from '../../vendor/vehicles/tolvan_box.anchors.json' with { type: 'json' };

const DOCUMENTS = { aster_sedan: aster, vireo_coupe: vireo, mote_hatch: mote, halden_suv: halden, tolvan_box: tolvan };
const anchorCache = new Map();

/** Interaction anchors of a vehicle model (null for a model without an anchors sidecar). */
export function vehicleAnchors(modelId) {
  if (!anchorCache.has(modelId)) anchorCache.set(modelId, DOCUMENTS[modelId] ? createVehicleAnchors(DOCUMENTS[modelId]) : null);
  return anchorCache.get(modelId);
}

/** Anchor seat for an OpenCity seat id; Tolvan has no rear seats, so its anchors only cover the cab. */
export function anchorSeat(modelId, seatId) {
  const anchors = vehicleAnchors(modelId);
  return anchors?.seats.includes(seatId) ? anchors.forSeat(seatId) : null;
}

/** Quality tier -> anim-graph tier (same names; anything unknown plays MEDIUM). */
export const actionTier = quality => (AG.TIER_NAMES.includes(quality) ? quality : 'MEDIUM');

/** Clip names per seat role. */
export const ROLE_CLIPS = {
  driver: { enter: 'enter', idle: 'driveIdle', exit: 'exit', jacked: 'jacked',
    enterRunning: 'enterRunning', exitMoving: 'exitMoving', jackRunning: 'jackRunning' },
  passenger: { enter: 'enterPassenger', idle: 'rideIdle', exit: 'exitPassenger', jacked: 'jackedPassenger',
    enterRunning: 'enterRunningPassenger', exitMoving: 'exitMovingPassenger', jackRunning: 'jackRunning' },
};
export const roleOf = seat => (seat?.data.role === 'driver' ? 'driver' : 'passenger');

const yawOf = q => Math.atan2(2 * (q[0] * q[2] + q[3] * q[1]), 1 - 2 * (q[0] * q[0] + q[1] * q[1]));

/**
 * createCarActor(character, { tier }) -> actor. One per animated person (the player, a carjack victim or attacker).
 *   actor.frame        { position, quaternion } world transform of the car (set with setFrame before update)
 *   actor.doorState    { doorFraction, steer } read by the anchors (the actual door fraction of the action's door)
 *   actor.walkTo(position, yaw)  walk the root to an approach point (actor.root holds the world root while walking)
 *   actor.steer(position, yaw, speed)  place the root for this frame with locomotion at `speed` m/s (B11: the run
 *                      alongside a rolling car, steered by the caller); actor.groundSpeed: the root's world ground speed
 *   actor.play(name, seat, opts) play a baked vehicle clip on a seat's anchors (mirrored for a +X door)
 *   actor.update(dt) ; actor.placement(outPosition, outQuaternion) ; actor.apply() writes the pose to the bones
 */
export function createCarActor(character, { tier = 'HIGH' } = {}) {
  const frame = { position: [0, 0, 0], quaternion: [0, 0, 0, 1] };
  const doorState = { doorFraction: 0, steer: 0 };
  const root = { position: [0, 0, 0], yaw: 0 };
  const approach = AG.createApproach({ walkSpeed: 1.55, turnRate: 6 });
  const binding = AG.bindCharacter(character);
  const yawQ = new Float32Array(4);
  let skel, sm, move, animator, baked = null, tierName = actionTier(tier), seat = null, clip = null;
  const walkTarget = [0, 0, 0];
  let walkTime = 0;
  // B11: steered locomotion speed (< 0: none), the root's world ground speed and the legs blend of running clips
  let steerSpeed = -1, groundSpeed = 0, legsDt = 0, havePrev = false;
  const prevRoot = [0, 0, 0], legPose = AG.createPose(), legParams = { speed: 0 };

  function build() {
    const rig = prepareRig(character.restHeads());
    skel = AG.createSkeleton(rig);
    const context = makeContext(rig);
    const idle = AG.fromAvatarClip(CLIPS.idle, context, { skeleton: skel });
    const walk = AG.fromAvatarClip(CLIPS.walk, context, { skeleton: skel });
    const run = AG.fromAvatarClip(CLIPS.run, context, { skeleton: skel });
    move = AG.blend1D({ samples: [{ clip: idle, at: 0 }, { clip: walk, at: walk.speed }, { clip: run, at: run.speed }],
      param: 'speed', matchSpeed: true, maxRate: 2.4 });
    sm = AG.createStateMachine({ states: { move: { node: move } }, params: { speed: 0 } });
    animator = AG.createAnimator({ skeleton: skel, stateMachine: sm, tier: tierName });
    baked = null;
    clip = null;
  }
  build();

  /** World ground speed of the root and, while a running clip's `legs` curve is up, the locomotion legs at that speed. */
  function runningLegs(dt) {
    const p = animator.actionActive ? animator.runner.position : root.position;
    if (havePrev && dt > 0) {
      const v = Math.hypot(p[0] - prevRoot[0], p[2] - prevRoot[2]) / dt;
      groundSpeed += (Math.min(v, 12) - groundSpeed) * Math.min(1, dt * 12);
    } else if (steerSpeed >= 0) groundSpeed = steerSpeed;
    prevRoot[0] = p[0]; prevRoot[1] = p[1]; prevRoot[2] = p[2]; havePrev = true;
    const w = animator.actionActive ? animator.runner.curve('legs', 0) : 0;
    if (w <= 0) { legsDt = 0; return; }
    // the same blend the run-up used (its stride phase carries on), every tier: MINIMAL has no override layers
    legsDt += dt;
    if (!animator.changed) return;
    legParams.speed = groundSpeed;
    move.advance(legsDt, legParams);
    move.evaluate(legPose);
    AG.blendPose(animator.pose, animator.pose, legPose, Math.min(1, w), AG.MASKS.legs);
    legsDt = 0;
  }

  const actor = {
    character, frame, doorState, root,
    get animator() { return animator; },
    get runner() { return animator.runner; },
    get pose() { return animator.pose; },
    get acting() { return animator.actionActive; },
    get walking() { return approach.active; },
    get arrived() { return approach.arrived; },
    get seat() { return seat; },
    get clip() { return clip; },
    get t() { return animator.actionActive ? animator.runner.t : 0; },
    get done() { return animator.actionActive && animator.runner.done; },
    get tier() { return tierName; },
    /** World ground speed of the root (m/s), smoothed: what the legs of a running clip stride at. */
    get groundSpeed() { return groundSpeed; },
    /** Bake the vehicle clips for this body (lazily; about 10-40 ms once per body). */
    actions() { return (baked ??= AG.bakeVehicleActions(skel)); },
    /** The character's body changed: re-measure (the next action re-bakes). */
    rebuild() { build(); },
    setTier(quality) {
      const next = actionTier(quality);
      if (next === tierName) return;
      tierName = next;
      animator.setTier(next);
    },
    setFrame(position, quaternion) {
      frame.position[0] = position[0]; frame.position[1] = position[1]; frame.position[2] = position[2];
      frame.quaternion[0] = quaternion[0]; frame.quaternion[1] = quaternion[1];
      frame.quaternion[2] = quaternion[2]; frame.quaternion[3] = quaternion[3];
    },
    /** Put the root (world ground point, yaw) where locomotion left the character. */
    setRoot(position, yaw) {
      root.position[0] = position[0]; root.position[1] = position[1]; root.position[2] = position[2]; root.yaw = yaw;
    },
    /** B11: the caller steers the root this frame (a sprint alongside a moving car); locomotion plays at `speed`. */
    steer(position, yaw, speed) {
      approach.cancel();
      actor.setRoot(position, yaw);
      steerSpeed = Math.max(0, speed);
    },
    /** The action-space start root [x, y, z, yaw] of a clip on a seat (where a running entry begins beside the door). */
    startRoot(name, forSeat, out = [0, 0, 0, 0]) { return AG.sampleMotion(actor.clipFor(name, forSeat), 0, out); },
    walkTo(position, yaw) {
      steerSpeed = -1;
      if (animator.actionActive) animator.stopAction({ blend: 0.25 });
      clip = null;
      walkTarget[0] = position[0]; walkTarget[2] = position[2];
      walkTime = 0;
      approach.begin({ position, yaw });
    },
    clipFor(name, forSeat) {
      const base = actor.actions()[name];
      return forSeat.side > 0 ? base.mirrored : base;
    },
    /** Play a vehicle clip on a seat. opts: from ({ position, yaw }), blend, speed, startAt, onEvent, leader, follow. */
    play(name, forSeat, { blend = 0.3, ...opts } = {}) {
      approach.cancel();
      steerSpeed = -1;
      seat = forSeat;
      clip = actor.clipFor(name, forSeat);
      animator.playAction(clip, { anchors: forSeat.provider(doorState), frame, blend, ...opts });
      return animator.runner;
    },
    /** Leave any action / approach and return to standing locomotion at the current placement. */
    stop(blend = 0.2) {
      if (animator.actionActive) {
        const r = animator.runner;
        actor.setRoot(r.position, yawOf(r.quaternion));
        animator.stopAction({ blend });
      }
      approach.cancel();
      sm.set('speed', 0);
      steerSpeed = -1;
      havePrev = false;
      clip = null;
      seat = null;
    },
    update(dt) {
      sm.set('speed', approach.active ? approach.update(dt, root) : Math.max(0, steerSpeed));
      if (approach.active) {
        // createApproach only reports arrival once the facing is within 0.25 rad, but inside its arrive radius it stops
        // turning short of the final facing (its align blend is not complete there): stopped at the point is arrived
        // (the action's start warp absorbs the residual yaw). A walk blocked for 8 s gives up where it stands.
        walkTime += dt;
        const near = Math.hypot(walkTarget[0] - root.position[0], walkTarget[2] - root.position[2]) < 0.2;
        if ((near && approach.speed < 0.3) || walkTime > 8) approach.cancel();
      }
      animator.update(dt);
      runningLegs(dt);
    },
    /** World placement of the animation root (ground point under the character, facing). */
    placement(outPosition, outQuaternion) {
      if (animator.actionActive) {
        const r = animator.runner;
        outPosition[0] = r.position[0]; outPosition[1] = r.position[1]; outPosition[2] = r.position[2];
        outQuaternion[0] = r.quaternion[0]; outQuaternion[1] = r.quaternion[1];
        outQuaternion[2] = r.quaternion[2]; outQuaternion[3] = r.quaternion[3];
      } else {
        outPosition[0] = root.position[0]; outPosition[1] = root.position[1]; outPosition[2] = root.position[2];
        AG.qyaw(yawQ, 0, root.yaw);
        outQuaternion[0] = yawQ[0]; outQuaternion[1] = yawQ[1]; outQuaternion[2] = yawQ[2]; outQuaternion[3] = yawQ[3];
      }
    },
    get yaw() { return animator.actionActive ? yawOf(animator.runner.quaternion) : root.yaw; },
    /** Write the pose onto the character's bones. */
    apply() { binding.apply(animator.pose); },
    /** Place a character whose root sits directly in the scene. */
    place(position, quaternion) { binding.place(position, quaternion, animator.pose); },
  };
  return actor;
}

/**
 * Start a paired action through two actors' animators (each blends in from its current pose): the leader's '@grab'
 * contact follows the follower's exposed joint and the follower's root is pulled toward the leader's hand. Update the
 * leader before the follower each frame.
 */
export function playPair(leader, follower, { seat, leaderClip, followerClip, leaderOpts = {}, followerOpts = {} }) {
  const lead = leader.clipFor(leaderClip, seat), follow = follower.clipFor(followerClip, seat);
  const grabJoint = follow.meta?.grabJoint ?? 'upperChest';
  follower.runner.exposeGrab(grabJoint);
  // the hand that holds the follower (the running carjack leads with the near, left hand; a mirrored bake swaps it)
  const hand = lead.meta?.hand ?? 'rightHand';
  leader.runner.exposeHand(seat.side > 0 ? hand.replace(/^left|^right/, side => (side === 'left' ? 'right' : 'left')) : hand);
  for (const m of lead.markers) if (m.anchor === '@grab') m.source = () => follower.runner;
  leader.play(leaderClip, seat, leaderOpts);
  follower.play(followerClip, seat, { ...followerOpts, leader: leader.runner, follow: follow.meta?.follow ?? null });
}

export { yawOf };

/**
 * A small pool of CharacterCreator puppets for the other person in a paired action (the occupant pulled out by the player,
 * an officer or thief pulling the player out). Created lazily in the background (createCharacter(look) -> Promise of a
 * character); take() returns null until one is ready, and the action falls back to its unpaired form.
 * prepare(root) -> Promise: links the puppet's shaders and uploads its textures and buffers before it joins the pool, so
 * the first carjack does not stall a frame on them (0.6-1 s on HIGH, B11).
 */
export function createPuppetPool({ scene, createCharacter, looks, size = 2, tier = 'MEDIUM', dress = null, prepare = null }) {
  const free = [], all = [];
  let loading = null, quality = tier, disposed = false;
  function preload() {
    loading ??= Promise.allSettled(Array.from({ length: size }, async (_, i) => {
      const character = await createCharacter(looks[i % looks.length]);
      if (disposed) { character.dispose(); return; }
      character.root.visible = false;
      character.root.traverse(o => { if (o.isMesh) o.frustumCulled = false; });
      await prepare?.(character.root).catch(() => {});
      if (disposed) { character.dispose(); return; }
      const puppet = { character, actor: createCarActor(character, { tier: quality }), look: i % looks.length, busy: false };
      puppet.release = () => {
        if (!puppet.busy) return;
        puppet.busy = false;
        puppet.actor.stop(0);
        character.root.removeFromParent();
        character.root.visible = false;
        free.push(puppet);
      };
      all.push(puppet);
      free.push(puppet);
    }));
    return loading;
  }
  return {
    preload,
    get ready() { return free.length; },
    /**
     * A free puppet (preferring the requested look), placed in the scene and visible; null when none is ready. `look` is
     * an index into `looks`, or an object with `cast` (that index) that `dress(puppet, look)` puts on the puppet (C12).
     */
    take(look = 0) {
      if (!free.length) { preload(); return null; }
      const want = look && typeof look === 'object' ? look.cast : look;
      const index = Math.max(0, free.findIndex(p => p.look === want));
      const puppet = free.splice(index, 1)[0];
      puppet.busy = true;
      puppet.actor.setTier(quality);
      scene.add(puppet.character.root);
      puppet.character.root.visible = true;
      dress?.(puppet, look);
      return puppet;
    },
    setTier(name) { quality = name; for (const p of all) p.actor.setTier(name); },
    get busy() { return all.filter(p => p.busy).length; },
    dispose() {
      disposed = true;
      for (const p of all) { p.character.root.removeFromParent(); p.character.dispose(); }
      all.length = free.length = 0;
    },
  };
}
