// B1: the player's animated vehicle transfers. Gameplay (seat claims, releases, carjack ejection) stays in interaction.js,
// carjack.js and vehicles/index.js; this controller plays the matching anim-graph actions (car-actions.js) on the player's
// avatar and on short-lived victim / attacker puppets, drives each action's door from the clip's door curve, and calls
// back at the gameplay markers. While it owns the avatar the player's capsule stays suspended (player.setSeated) and the
// avatar is placed by the action, so the camera follows the animated root.
//
// Player phases: walk (approach the door) -> enter -> seated (looping idle, hands on the wheel grips) -> exit | bail |
// jacked. A paired carjack runs the player as leader ('jack', then the entry from the clip's sit point) and a puppet as
// the dragged-out occupant; police extraction and NPC carjacks run a puppet attacker against the seated player.
//
// B11, moving cars (thresholds in moving-transfer.js): match (sprint alongside the rolling car to where the running clip
// starts, the root steered, feet matched to the ground speed) -> enterRunning (hook the handle, pull the door out on the
// run, leap onto the seat) | jackRunning (pull the driver out on the run; the driver tumbles off at the car's speed).
// Leaving: step (exitMoving: step off and run on with the car's momentum) or bail (B1's swing-out, then a ragdoll tumble
// carrying the car's velocity where the tier allows it, else B1's canned slide). The core keeps doors shut while a car
// moves, so a moving transfer's door is drawn from its clip (swingDoor) instead.
import * as AG from '../../vendor/extensions/anim-graph/index.js';
import { anchorSeat, createCarActor, playPair, ROLE_CLIPS, roleOf, yawOf } from './car-actions.js';
import { ENTER_MAX, ESCAPE_SPEED, STEP_AWAY } from './moving-transfer.js';

export const ENTER_SPEED = 1.45;
export const EXIT_SPEED = 1.5;
export const JACK_SPEED = 1.15;
const APPROACH_SKIP = 0.4;
// bail: the exit clip from the leg swinging out, played fast for BAIL_OUT seconds, then the fall and get-up
const BAIL_FROM = 1.35, BAIL_SPEED = 2.6, BAIL_OUT = 0.42;
// B11 match: give up after MATCH_TIMEOUT s; close the gap at MATCH_GAIN m/s per metre, accelerating at most MATCH_ACCEL
// (a run-up from a standstill); the running clip starts within MATCH_REACH m of its start at under MATCH_REL m/s relative
const MATCH_TIMEOUT = 3.5, MATCH_GAIN = 3.2, MATCH_ACCEL = 14, MATCH_REACH = 0.3, MATCH_REL = 0.9;
// the run-up looks RUN_CLEARANCE m (the body's half-width) past its next step; a pole, bin or bench in the way is run
// round by turning the step through SIDESTEP radians either way; boxed in for BLOCK_GRACE s it gives up ('blocked')
const RUN_CLEARANCE = 0.3, SIDESTEP = [0.5, -0.5, 1.05, -1.05], BLOCK_GRACE = 0.35;
// a ragdoll tumble is told to get up after TUMBLE_LIMIT s on the ground; the get-up plays from the fall clip's lying time
const TUMBLE_LIMIT = 5, LIE_AFTER_LAND = 0.5;

const P = [0, 0, 0], Q = [0, 0, 0, 1], W = [0, 0, 0], V = [0, 0, 0], L = [0, 0, 0], S4 = [0, 0, 0, 0];

/** Rotate v by quaternion q into out. */
function qrot(q, v, out) {
  const [qx, qy, qz, qw] = q, [x, y, z] = v;
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  out[0] = x + qw * tx + (qy * tz - qz * ty);
  out[1] = y + qw * ty + (qz * tx - qx * tz);
  out[2] = z + qw * tz + (qx * ty - qy * tx);
  return out;
}

/** Car-local point -> world through a { position, quaternion } frame. */
export function toWorld(frame, p, out = [0, 0, 0]) {
  const [qx, qy, qz, qw] = frame.quaternion, [x, y, z] = p;
  const ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = -qx * x - qy * y - qz * z;
  out[0] = ix * qw + iw * -qx + iy * -qz - iz * -qy + frame.position[0];
  out[1] = iy * qw + iw * -qy + iz * -qx - ix * -qz + frame.position[1];
  out[2] = iz * qw + iw * -qz + ix * -qy - iy * -qx + frame.position[2];
  return out;
}

/** World point -> car-local through a { position, quaternion } frame. */
export function toLocal(frame, p, out = [0, 0, 0]) {
  const [qx, qy, qz, qw] = frame.quaternion;
  const d = [p[0] - frame.position[0], p[1] - frame.position[1], p[2] - frame.position[2]];
  return qrot([-qx, -qy, -qz, qw], d, out);
}

/**
 * createCarEntry({ player, carState(id) -> { position, quaternion, modelId, linear? } | null, setDoor(id, door, fraction),
 *   doorFraction(id, door), tier, puppets, ragdoll }) -> controller.
 * ragdoll(character) -> a hitreact reactor with its ragdoll on (B11 tumbles), or null where the tier has none.
 */
export function createCarEntry({ player, carState, setDoor, doorFraction, tier = 'MEDIUM', puppets = null, ragdoll = () => null,
  ragdollClear = () => true, onEvent = () => {} }) {
  let actor = null, cancelRest = null, quality = tier;
  let action = null;
  let victim = null; // { puppet, id, onDone, tumble? }: the occupant the player drags out
  let attacker = null; // { puppet, id }: the officer (or thief) who drags the player out
  let swing = null; // { id, door, fraction }: the drawn door of a moving transfer (the core keeps it shut)
  const hook = { render, get kind() { return action?.kind ?? null; } };
  const canonical = AG.canonicalTarget();

  function ensureActor() {
    if (actor) return actor;
    actor = createCarActor(player.character, { tier: quality });
    cancelRest = player.character.onRestChange?.(() => actor?.rebuild());
    return actor;
  }

  function frameFor(id, a = actor) {
    const car = carState(id);
    if (!car) return false;
    a.setFrame(car.position, car.quaternion);
    return true;
  }

  /** The car's ground velocity (world m/s); 0 when the car state has none. */
  function carVelocity(id, out = V) {
    const lin = carState(id)?.linear;
    out[0] = lin?.[0] ?? 0; out[1] = 0; out[2] = lin?.[2] ?? 0;
    return out;
  }

  function begin(next) {
    if (next.kind !== 'extract') dropAttacker();
    action = next;
    swing = null;
    player.setRider(hook);
    return true;
  }

  function finish() {
    action = null;
    swing = null;
    actor?.stop(0);
    player.setRider(null);
  }

  /** A moving transfer's door: drawn from the clip, applied to the core where it allows (closing always). */
  function driveDoor(a, fraction) {
    setDoor(a.id, a.door, fraction);
    swing = a.moving ? { id: a.id, door: a.door, fraction } : null;
  }

  /** Walk-up + entry. entrySeat: the seat at the door used; claimSeat: the seat taken (driver through the passenger door). */
  function enter({ id, modelId, entrySeat, claimSeat = entrySeat, onSeated = () => {}, startAt = 0, blend = 0.3, start = null }) {
    const seat = anchorSeat(modelId, entrySeat);
    if (!seat || !frameFor(id, ensureActor())) return false;
    const claim = anchorSeat(modelId, claimSeat) ?? seat;
    const pose = start ?? { position: player.getPose().position, yaw: player.facing };
    actor.stop(0);
    actor.setRoot(pose.position, pose.yaw);
    begin({ kind: 'enter', id, modelId, seat, claim, door: seat.data.door, phase: 'walk', onSeated, startAt, blend, events: [] });
    const target = toWorld(actor.frame, seat.point('approach', actor.doorState, W), [0, 0, 0]);
    target[1] = pose.position[1];
    const yaw = yawOf(actor.frame.quaternion) + seat.data.approachYaw;
    if (startAt > 0 || Math.hypot(target[0] - pose.position[0], target[2] - pose.position[2]) < APPROACH_SKIP) startEnter();
    else actor.walkTo(target, yaw);
    return true;
  }

  /**
   * B11: board a moving car. Sprint alongside to where the running entry starts, then play it (the clip rides the car
   * frame). start: { position, yaw, velocity } of the on-foot player (the run-up starts at that velocity, no pop).
   * blocked(from, to): true when the run-up would go through a wall. onAbort(position, yaw, velocity, reason) hands back
   * on foot when the car gets away ('too-fast', 'timeout') or the way is blocked ('blocked').
   */
  function enterMoving({ id, modelId, entrySeat, claimSeat = entrySeat, onSeated = () => {}, start, blocked = () => false,
    onAbort = () => {} }) {
    const seat = anchorSeat(modelId, entrySeat);
    if (!seat || !frameFor(id, ensureActor())) return false;
    const claim = anchorSeat(modelId, claimSeat) ?? seat;
    actor.stop(0);
    const clip = ROLE_CLIPS[roleOf(seat)].enterRunning;
    beginMatch({ kind: 'enter', id, modelId, seat, claim, door: seat.data.door, onSeated, clip, blocked, onAbort, events: [] }, start);
    return true;
  }

  /** Start the run-up (phase 'match') toward the start root of a.clip. */
  function beginMatch(a, start) {
    actor.setRoot(start.position, start.yaw);
    const v = start.velocity ?? [0, 0, 0];
    Object.assign(a, { phase: 'match', moving: true, elapsed: 0, stuck: 0, velocity: [v[0], 0, v[2]],
      slot: actor.startRoot(a.clip, a.seat, [0, 0, 0, 0]).slice() });
    a.ready ??= () => true;
    begin(a);
    actor.steer(start.position, start.yaw, Math.hypot(v[0], v[2]));
  }

  /** One step of the run-up. False when it ended (handed back on foot, or the clip started this frame is fine too). */
  function stepMatch(a, dt) {
    const root = actor.root, car = carVelocity(a.id), carSpeed = Math.hypot(car[0], car[2]);
    a.elapsed += dt;
    if (carSpeed > ESCAPE_SPEED || a.elapsed > MATCH_TIMEOUT) return abortMatch(a, carSpeed > ESCAPE_SPEED ? 'too-fast' : 'timeout');
    // the clip's start root, pushed wider from the body while the runner is still behind or ahead of the door
    toLocal(actor.frame, root.position, L);
    const side = Math.sign(a.slot[0]) || -1;
    const wide = Math.min(0.9, Math.max(0, Math.abs(L[2] - a.slot[2]) - 0.6) * 0.45);
    const target = toWorld(actor.frame, [a.slot[0] + side * wide, a.slot[1], a.slot[2]], W);
    const ex = target[0] - root.position[0], ez = target[2] - root.position[2], gap = Math.hypot(ex, ez);
    // desired: the car's velocity plus a closing speed, never faster than the player can run
    let dx = car[0] + ex * MATCH_GAIN, dz = car[2] + ez * MATCH_GAIN;
    const top = Math.hypot(dx, dz);
    if (top > ENTER_MAX) { dx *= ENTER_MAX / top; dz *= ENTER_MAX / top; }
    const v = a.velocity, cx = dx - v[0], cz = dz - v[2], change = Math.hypot(cx, cz), max = MATCH_ACCEL * dt;
    const k = change > max ? max / change : 1;
    v[0] += cx * k; v[2] += cz * k;
    if (aheadBlocked(a, root.position, v[0], v[2], dt)) {
      // the way ahead is blocked: run round it, but a wall that stays in the way for BLOCK_GRACE s ends the run-up
      a.stuck += dt;
      if (a.stuck > BLOCK_GRACE) return abortMatch(a, 'blocked');
      const turn = SIDESTEP.find(angle => !aheadBlocked(a, root.position, ...turned(v, angle), dt));
      if (turn === undefined) {
        v[0] = 0;
        v[2] = 0;
      } else {
        const [x, z] = turned(v, turn);
        v[0] = x;
        v[2] = z;
      }
    } else a.stuck = 0;
    const next = [root.position[0] + v[0] * dt, root.position[1], root.position[2] + v[2] * dt];
    // face the way the body runs; on the last metre turn to the clip's start facing (along the car)
    const speed = Math.hypot(v[0], v[2]);
    const slotYaw = yawOf(actor.frame.quaternion) + a.slot[3];
    const want = gap < 1.2 || speed < 0.6 ? slotYaw : Math.atan2(v[0], v[2]);
    const turn = Math.atan2(Math.sin(want - root.yaw), Math.cos(want - root.yaw));
    actor.steer(next, root.yaw + turn * Math.min(1, dt * 9), speed);
    if (gap < MATCH_REACH && Math.hypot(v[0] - car[0], v[2] - car[2]) < MATCH_REL && a.ready()) startRunning(a);
    return true;
  }

  /** [x, z] of velocity v turned by `angle` radians about the vertical. */
  function turned(v, angle) {
    const c = Math.cos(angle), s = Math.sin(angle);
    return [v[0] * c + v[2] * s, v[2] * c - v[0] * s];
  }

  /** True when a step at (vx, vz) for dt, plus the body's clearance, would run into something. */
  function aheadBlocked(a, from, vx, vz, dt) {
    const speed = Math.hypot(vx, vz);
    if (speed < 1e-3) return false;
    const reach = (speed * dt + RUN_CLEARANCE) / speed;
    return a.blocked(from, [from[0] + vx * reach, from[1], from[2] + vz * reach]);
  }

  function abortMatch(a, reason) {
    actor.placement(P, Q);
    const yaw = actor.yaw, at = [P[0], P[1], P[2]], velocity = [a.velocity[0], 0, a.velocity[2]];
    if (a.door) setDoor(a.id, a.door, 0);
    dropVictim();
    finish();
    a.onAbort?.(at, yaw, velocity, reason);
    return false;
  }

  /** The run-up reached the clip's start: play the running entry (or carjack) from where the runner is. */
  function startRunning(a) {
    const from = { position: actor.root.position, yaw: actor.root.yaw };
    actor.doorState.doorFraction = doorFraction(a.id, a.door);
    if (a.kind === 'jack') { startRunningJack(a, from); return; }
    a.phase = 'enter';
    actor.play(a.clip, a.seat, { from, blend: 0.2, speed: 1, onEvent: event => emitEvent(a, event) });
  }

  function startEnter() {
    const a = action;
    a.phase = 'enter';
    actor.doorState.doorFraction = doorFraction(a.id, a.door);
    if (actor.acting) { // chained from the carjack pull: start where the attacker stands
      actor.placement(P, Q);
      actor.setRoot(P, actor.yaw);
    }
    actor.play(ROLE_CLIPS[roleOf(a.seat)].enter, a.seat, { from: { position: actor.root.position, yaw: actor.root.yaw },
      blend: a.blend, speed: ENTER_SPEED, startAt: a.startAt, onEvent: event => emitEvent(a, event) });
  }

  function emitEvent(a, event) {
    a.events?.push(event.name);
    onEvent({ kind: a.kind, id: a.id, door: a.door, name: event.name, moving: Boolean(a.moving) });
    if (a.kind === 'enter' && event.name === 'seat_contact') a.contact = true;
    if (a.kind === 'jack' && event.name === 'release') a.onRelease?.();
    // B11 running carjack: the clip carries on into the seat; at the seat contact it becomes the entry (gameplay
    // claims the seat through onPulled, which finds this action chained as an entry)
    if (a.kind === 'jack' && a.moving && event.name === 'seat_contact') {
      a.kind = 'enter';
      a.phase = 'enter';
      a.contact = true;
      a.onPulled?.();
    }
  }

  /** Snap into the seated loop (restore, teleport into a car, an entry that skipped its animation). */
  function seat({ id, modelId, seatId, blend = 0 }) {
    const claim = anchorSeat(modelId, seatId);
    if (!claim || !frameFor(id, ensureActor())) return false;
    begin({ kind: 'seated', id, modelId, seat: claim, claim, door: claim.data.door, phase: 'seated' });
    actor.play(ROLE_CLIPS[roleOf(claim)].idle, claim, { blend });
    return true;
  }

  /** Exit through `seatId`'s door (the own seat or an alternate). onDone(position, yaw) hands back to the on-foot controller. */
  function exit({ id, modelId, seatId, fromSeat = seatId, onDone, speed = EXIT_SPEED, startAt = 0, kind = 'exit' }) {
    const seatAnchors = anchorSeat(modelId, seatId);
    if (!seatAnchors || !frameFor(id, ensureActor())) return false;
    const seated = action?.kind === 'seated' && action.id === id;
    begin({ kind, id, modelId, seat: seatAnchors, door: seatAnchors.data.door, phase: 'exit', onDone, fromSeat, events: [] });
    actor.doorState.doorFraction = doorFraction(id, seatAnchors.data.door);
    actor.play(ROLE_CLIPS[roleOf(anchorSeat(modelId, fromSeat) ?? seatAnchors)].exit, seatAnchors,
      { blend: seated ? 0.3 : 0, speed, startAt, onEvent: event => emitEvent(action, event) });
    return true;
  }

  /**
   * B11: step out of a car rolling at walking or jogging pace. The door opens on the move, a foot goes out and the
   * player steps off onto the road and runs on; onDone(position, yaw, velocity) hands back with the root's ground velocity.
   */
  function stepOut({ id, modelId, seatId, onDone }) {
    const seatAnchors = anchorSeat(modelId, seatId);
    if (!seatAnchors || !frameFor(id, ensureActor())) return false;
    const seated = action?.kind === 'seated' && action.id === id;
    begin({ kind: 'step', moving: true, id, modelId, seat: seatAnchors, door: seatAnchors.data.door, phase: 'exit', onDone, events: [] });
    actor.doorState.doorFraction = doorFraction(id, seatAnchors.data.door);
    actor.play(ROLE_CLIPS[roleOf(seatAnchors)].exitMoving, seatAnchors,
      { blend: seated ? 0.25 : 0, speed: 1, onEvent: event => emitEvent(action, event) });
    return true;
  }

  /**
   * Bail out of a moving car through seatId's door: swing out (the end of the exit clip, fast), then tumble along the road
   * with the car's momentum - a ragdoll carrying the car's velocity where the tier has one (B11), else the victim's fall
   * and get-up from the carjack clip sliding on (B1) - and hand back on foot. slide(from, to) returns how far (0..1) the
   * canned slide may go before it meets a wall.
   */
  function bail({ id, modelId, seatId, velocity, slide = () => 1, onDone }) {
    const seatAnchors = anchorSeat(modelId, seatId);
    if (!seatAnchors || !frameFor(id, ensureActor())) return false;
    begin({ kind: 'bail', moving: true, id, modelId, seat: seatAnchors, door: seatAnchors.data.door, phase: 'out', onDone, slide,
      velocity: [velocity[0], 0, velocity[2]], elapsed: 0, events: [] });
    actor.doorState.doorFraction = 0.7;
    actor.play(ROLE_CLIPS[roleOf(seatAnchors)].exit, seatAnchors, { blend: 0.1, speed: BAIL_SPEED, startAt: BAIL_FROM,
      onEvent: event => emitEvent(action, event) });
    return true;
  }

  // ---------------------------------------------------------------- tumbles (B11)
  /**
   * A body leaves a moving car as a ragdoll (hitreact) that starts with the car's velocity plus a push away from the
   * door. The fall clip plays on as the ragdoll's muscle targets, held on its lying pose; once the ragdoll has come to
   * rest the get-up plays from there (hitreact blends from where the body lies). Null when the tier has no ragdoll (the
   * caller slides the canned fall instead). follow(dx, dz): the body's root moved by this much in its parent's frame -
   * the caller moves the frame under it, so the character root (and the camera on it) stays with the body. car: the id
   * it came out of; the host's ragdollClear(reactor, car) turns on collisions with cars once the body is clear of it.
   */
  function startTumble(who, character, { car, clip, seatAnchors, velocity, outward, follow }) {
    const reactor = ragdoll(character);
    if (!reactor) return null;
    const jacked = who.actions()[clip];
    const land = jacked.events.find(e => e.name === 'fall_land')?.t ?? 3.4;
    const release = jacked.events.find(e => e.name === 'release')?.t ?? 2.6;
    who.play(clip, seatAnchors, { blend: 0.12, speed: 1.15, startAt: release, onEvent: () => {} });
    const kick = 1.3;
    reactor.knockdown({ direction: [outward[0], 0.25, outward[2]],
      velocity: [velocity[0] + outward[0] * kick, 0.4, velocity[2] + outward[2] * kick] });
    return { reactor, car, solid: false, clip, seatAnchors, lie: land + LIE_AFTER_LAND, down: 0, rising: false, follow, y: character.root.position.y };
  }

  /** One frame of a ragdoll tumble on actor `who` / `character`. Returns 'down', 'rising' or 'done'. */
  function stepTumble(t, who, character, dt) {
    if (!t.rising) {
      // hold the fall clip on its lying pose: the muscles pull toward it while the ragdoll rolls
      who.update(who.t < t.lie ? dt : 0);
      t.down += dt;
      if (t.reactor.state === 'downed' && t.down > TUMBLE_LIMIT) t.reactor.reaction.recover?.();
    } else who.update(dt);
    const r = character.root.position;
    if (t.world) r.set(t.world[0], t.y, t.world[2]); else r.set(0, t.y, 0);
    const result = t.reactor.update(dt, AG.toCanonical(who.pose, canonical));
    // the body starts inside the car's door, so it ignores cars until it is clear of this one (the host's test); from
    // then on a car that rolls or rebounds into it shoves it rather than passing through
    if (!t.solid && t.reactor.driver?.active) t.solid = ragdollClear(t.reactor, t.car);
    if (!t.rising && result.state === 'recovering') {
      t.rising = true;
      const shift = t.reactor.takeRecenter();
      if (shift) t.follow(shift[0], shift[2], true);
      who.play(t.clip, t.seatAnchors, { blend: 0, speed: 1, startAt: t.lie, onEvent: () => {} });
    }
    // keep the frame under the body: the horizontal root offset the ragdoll pose added moves into the frame
    const dx = r.x - (t.world?.[0] ?? 0), dz = r.z - (t.world?.[2] ?? 0);
    if (dx || dz) t.follow(dx, dz, false);
    if (t.rising && who.done && result.state === 'standing' && !result.blend) return 'done';
    return t.rising ? 'rising' : 'down';
  }

  function endTumble(t) { t?.reactor.dispose(); }

  /** Outward direction of a seat's door in world space. */
  function outwardOf(frame, seatAnchors, out = [0, 0, 0]) {
    qrot(frame.quaternion, [seatAnchors.side || -1, 0, 0], out);
    const l = Math.hypot(out[0], out[2]) || 1;
    out[0] /= l; out[1] = 0; out[2] /= l;
    return out;
  }

  function stepBail(a, dt, group, inner) {
    a.elapsed += dt;
    if (a.phase === 'out') {
      if (!frameFor(a.id)) return false;
      actor.doorState.doorFraction = Math.min(0.75, a.elapsed * 3);
      swing = { id: a.id, door: a.door, fraction: actor.doorState.doorFraction };
      if (a.elapsed < BAIL_OUT) return true;
      // leave the car: the action frame continues with the car's momentum and slows like a body on asphalt
      swing = null;
      a.phase = 'tumble';
      const fall = ROLE_CLIPS[roleOf(a.seat)].jacked;
      // B11: a ragdoll tumble carrying the car's velocity where the tier allows; the frame holds still under it
      actor.placement(P, Q);
      // fold the pose's root offset into the group so the body does not jump when the ragdoll takes over; from here the
      // group (and the camera on it) follows the body: the ragdoll's horizontal root offset moves into the group
      const root = actor.pose.root, yawQ = [Q[0], Q[1], Q[2], Q[3]], at = [P[0], P[1], P[2]];
      inner.position.set(0, root[1], 0);
      const tumble = startTumble(actor, player.character, { car: a.id, clip: fall, seatAnchors: a.seat, velocity: a.velocity,
        outward: outwardOf(actor.frame, a.seat),
        follow(dx, dz, world) {
          if (world) { at[0] += dx; at[2] += dz; } else { qrot(yawQ, [dx, 0, dz], W); at[0] += W[0]; at[2] += W[2]; }
          group.position.set(at[0], at[1], at[2]);
        } });
      if (tumble) {
        qrot(yawQ, [root[0], 0, root[2]], W);
        at[0] += W[0]; at[2] += W[2];
        group.position.set(at[0], at[1], at[2]);
        group.quaternion.set(yawQ[0], yawQ[1], yawQ[2], yawQ[3]);
        inner.quaternion.set(0, 0, 0, 1);
        Object.assign(a, { tumble, at, yawQ });
        return true;
      }
      actor.play(fall, a.seat, { blend: 0.18, speed: 1.15, startAt: actor.actions()[fall].events.find(e => e.name === 'release')?.t ?? 2.6,
        onEvent: event => emitEvent(action, event) });
      return true;
    }
    if (a.tumble) return true;
    const v = a.velocity, f = actor.frame.position;
    const nx = f[0] + v[0] * dt, nz = f[2] + v[2] * dt;
    const k = a.slide([f[0], f[1], f[2]], [nx, f[1], nz]);
    f[0] += (nx - f[0]) * k; f[2] += (nz - f[2]) * k;
    const decay = Math.exp(-(k < 1 ? 30 : 2.4) * dt);
    v[0] *= decay; v[2] *= decay;
    return true;
  }

  /** The player's ragdoll tumble (bail on a ragdoll tier): runs instead of the action placement. */
  function renderTumble(a, dt) {
    if (stepTumble(a.tumble, actor, player.character, dt) !== 'done') return;
    // hand back where the body got up (the group follows the body), facing the group's way
    endTumble(a.tumble);
    a.tumble = null;
    action = null;
    a.onDone?.([a.at[0], a.at[1], a.at[2]], yawOf(a.yawQ));
    if (!action) finish();
  }

  function render(dt, group, inner) {
    const a = action;
    if (!a || !actor) return;
    if (a.kind === 'bail') {
      if (!stepBail(a, dt, group, inner)) { cancel(); return; }
      if (a.tumble) { renderTumble(a, dt); return; }
    } else if (!frameFor(a.id)) { cancel(); return; }
    if (a.kind !== 'bail') actor.doorState.doorFraction = swing?.id === a.id && a.moving ? swing.fraction : doorFraction(a.id, a.door);
    if (a.phase === 'walk' && !actor.walking) startEnter();
    if ((a.phase === 'match' || a.phase === 'jack-match') && !stepMatch(a, dt)) return;
    if (attacker && !stepAttacker(a, dt)) { cancel(); return; }
    actor.update(dt);
    if (a.kind !== 'seated' && a.kind !== 'bail' && a.kind !== 'extract' && actor.acting && actor.runner.clip?.curves?.door) {
      driveDoor(a, actor.runner.curve('door', actor.doorState.doorFraction));
    }
    if (victim) renderVictim(dt);
    if (a.phase === 'enter' && actor.done) {
      setDoor(a.id, a.door, 0);
      swing = null;
      a.phase = 'seated';
      a.kind = 'seated';
      a.moving = false;
      a.seat = a.claim;
      a.door = a.claim.data.door;
      actor.play(ROLE_CLIPS[roleOf(a.claim)].idle, a.claim, { blend: 0.35 });
      a.onSeated();
    } else if (a.phase === 'jack' && actor.done && a.chain === false) {
      // a rear occupant pulled out: the attacker stays on foot beside the emptied car, holding the clip's last pose
      // until the dragged-out occupant (drawn through this action) has got up
      if (victim) {
        if (!a.pulled) { a.pulled = true; a.onPulled?.(); }
        if (action !== a) return;
        actor.placement(P, Q);
        group.position.set(P[0], P[1], P[2]);
        group.quaternion.set(Q[0], Q[1], Q[2], Q[3]);
        const root = actor.pose.root;
        inner.position.set(root[0], root[1], root[2]);
        inner.quaternion.set(0, 0, 0, 1);
        actor.apply();
        return;
      }
      if (!a.pulled) a.onPulled?.();
      if (action !== a) return;
      actor.placement(P, Q);
      const yaw = actor.yaw;
      action = null;
      a.onDone?.([P[0], P[1], P[2]], yaw);
      if (!action) finish();
      return;
    } else if (a.phase === 'jack' && actor.done) {
      a.phase = 'walk';
      a.kind = 'enter';
      a.startAt = actor.actions().enter.meta?.sitFrom ?? 1.5;
      a.blend = 0.35;
      a.onPulled?.();
      if (action === a) startEnter();
    } else if ((a.phase === 'exit' || a.phase === 'tumble' || a.phase === 'extract') && actor.done) {
      setDoor(a.id, a.door, 0);
      swing = null;
      actor.placement(P, Q);
      const yaw = actor.yaw;
      // a step-out hands back running: the root's ground velocity (the car's, as the clip ends on the road) plus a
      // sidestep away from the door
      const velocity = a.kind === 'step' ? carVelocity(a.id, [0, 0, 0]) : null;
      if (velocity && frameFor(a.id)) {
        const out = outwardOf(actor.frame, a.seat);
        velocity[0] += out[0] * STEP_AWAY;
        velocity[2] += out[2] * STEP_AWAY;
      }
      action = null;
      a.onDone?.([P[0], P[1], P[2]], yaw, velocity);
      if (!action) finish();
      return;
    }
    actor.placement(P, Q);
    group.position.set(P[0], P[1], P[2]);
    group.quaternion.set(Q[0], Q[1], Q[2], Q[3]);
    const root = actor.pose.root;
    inner.position.set(root[0], root[1], root[2]);
    inner.quaternion.set(0, 0, 0, 1);
    actor.apply();
  }

  // ---------------------------------------------------------------- carjack (player attacker)
  /**
   * Walk up to an occupied (or locked) door and pull the occupant out. ready() says when the car is stopped and open to
   * the pull; onRelease fires at the clip's release marker (gameplay ejects the occupant there); onPulled when the
   * attacker stands in the opening (gameplay claims the seat; the entry continues from the clip's sit point). With
   * chain: false (a seat the attacker cannot drive from) the attacker stays outside: onDone(position, yaw) hands back.
   * B11 moving: true runs alongside the rolling car (onAbort as enterMoving) and plays the running carjack: the
   * occupant is pulled out at speed and tumbles off; the attacker carries on into the seat.
   */
  function jack({ id, modelId, entrySeat, claimSeat = entrySeat, occupant = null, ready = () => true, onPull, onRelease, onPulled, onSeated,
    onVictimDone, start = null, chain = true, onDone, moving = false, blocked = () => false, onAbort }) {
    const seatAnchors = anchorSeat(modelId, entrySeat);
    if (!seatAnchors || !frameFor(id, ensureActor())) return false;
    const pose = start ?? { position: player.getPose().position, yaw: player.facing };
    actor.stop(0);
    actor.setRoot(pose.position, pose.yaw);
    const a = { kind: 'jack', id, modelId, seat: seatAnchors, claim: anchorSeat(modelId, claimSeat) ?? seatAnchors, door: seatAnchors.data.door,
      phase: 'jack-walk', occupant, ready, onPull, onRelease, onPulled, onSeated: onSeated ?? (() => {}), onVictimDone, events: [], chain, onDone };
    if (moving && chain) {
      Object.assign(a, { clip: ROLE_CLIPS[roleOf(seatAnchors)].jackRunning, blocked, onAbort });
      beginMatch(a, pose);
      a.phase = 'jack-match';
      return true;
    }
    begin(a);
    const target = toWorld(actor.frame, seatAnchors.point('approach', actor.doorState, W), [0, 0, 0]);
    target[1] = pose.position[1];
    if (Math.hypot(target[0] - pose.position[0], target[2] - pose.position[2]) > APPROACH_SKIP) {
      actor.walkTo(target, yawOf(actor.frame.quaternion) + seatAnchors.data.approachYaw);
    }
    return true;
  }

  /** B11: the run-up reached the door of a moving occupied car: pull the occupant out on the run. */
  function startRunningJack(a, from) {
    a.phase = 'jack';
    const puppet = a.occupant && puppets ? puppets.take(a.occupant.look) : null;
    a.onPull?.();
    if (action !== a) { puppet?.release(); return; }
    if (!puppet) {
      // no puppet ready: the occupant gets out unseen as the door opens; the running entry boards the car
      a.onRelease?.();
      if (action !== a) return;
      a.kind = 'enter';
      a.phase = 'enter';
      actor.play(ROLE_CLIPS[roleOf(a.seat)].enterRunning, a.seat, { from, blend: 0.2, speed: 1, onEvent: event => {
        emitEvent(a, event);
        if (event.name === 'seat_contact') a.onPulled?.();
      } });
      return;
    }
    puppet.actor.setFrame(actor.frame.position, actor.frame.quaternion);
    const role = roleOf(a.seat);
    playPair(actor, puppet.actor, { seat: a.seat, leaderClip: a.clip, followerClip: ROLE_CLIPS[role].jacked,
      leaderOpts: { from, blend: 0.2, speed: 1, onEvent: event => emitEvent(a, event) },
      followerOpts: { blend: 0, speed: 1 } });
    victim = { puppet, id: a.id, onDone: a.onVictimDone, moving: true, seat: a.seat, clip: ROLE_CLIPS[role].jacked };
  }

  /** Called every frame while a jack waits at the door; starts the pull once the car is ready. */
  function updateJackStart() {
    const a = action;
    if (!a || a.phase !== 'jack-walk' || actor.walking || !a.ready()) return;
    a.phase = 'jack';
    const from = { position: actor.root.position, yaw: actor.root.yaw };
    const onLeaderEvent = event => emitEvent(a, event);
    const puppet = a.occupant && puppets ? puppets.take(a.occupant.look) : null;
    if (!puppet) {
      // nobody to pull (a locked empty car) or no puppet ready: the occupant gets out unseen; open the door and enter
      a.onRelease?.();
      if (action !== a) return;
      if (a.chain === false) {
        a.onPulled?.();
        if (action !== a) return;
        actor.placement(P, Q);
        const yaw = actor.yaw;
        action = null;
        a.onDone?.([P[0], P[1], P[2]], yaw);
        if (!action) finish();
        return;
      }
      a.phase = 'walk';
      a.kind = 'enter';
      a.blend = 0.3;
      a.onPulled?.();
      if (action === a) startEnter();
      return;
    }
    a.onPull?.();
    puppet.actor.setFrame(actor.frame.position, actor.frame.quaternion);
    const role = roleOf(a.seat);
    playPair(actor, puppet.actor, { seat: a.seat, leaderClip: 'jack', followerClip: ROLE_CLIPS[role].jacked,
      leaderOpts: { from, blend: 0.3, speed: JACK_SPEED, onEvent: onLeaderEvent },
      followerOpts: { blend: 0, speed: JACK_SPEED } });
    victim = { puppet, id: a.id, onDone: a.onVictimDone };
  }

  function renderVictim(dt) {
    const v = victim;
    const pa = v.puppet.actor;
    if (v.tumble) {
      if (stepTumble(v.tumble, pa, v.puppet.character, dt) !== 'done') return;
      const r = v.puppet.character.root, at = [v.tumble.world[0], v.tumble.ground, v.tumble.world[2]];
      const yaw = yawOf([r.quaternion.x, r.quaternion.y, r.quaternion.z, r.quaternion.w]);
      endTumble(v.tumble);
      v.tumble = null;
      dropVictim();
      v.onDone?.(at, yaw);
      return;
    }
    if (v.detached) {
      // B11 canned tumble: the fall clip's frame slides on with the car's momentum, slowing like a body on asphalt
      const f = pa.frame.position, vel = v.velocity, decay = Math.exp(-2.4 * dt);
      f[0] += vel[0] * dt; f[2] += vel[2] * dt;
      vel[0] *= decay; vel[2] *= decay;
    } else if (!frameFor(v.id, pa)) { dropVictim(); return; }
    pa.update(dt);
    // B11: pulled from a moving car, the occupant leaves the car frame at its release
    if (v.moving && !v.detached && pa.acting && pa.t >= (pa.clip?.events?.find(e => e.name === 'release')?.t ?? 2.6)) detachVictim(v, pa);
    if (v.tumble) return;
    pa.placement(P, Q);
    pa.place(P, Q);
    pa.apply();
    if (pa.done) {
      pa.placement(P, Q);
      const yaw = pa.yaw, at = [P[0], P[1], P[2]];
      dropVictim();
      v.onDone?.(at, yaw);
    }
  }

  /** The occupant leaves the moving car: a ragdoll tumble at the car's speed, else the canned fall sliding on. */
  function detachVictim(v, pa) {
    v.detached = true;
    const velocity = carVelocity(v.id, [0, 0, 0]);
    pa.placement(P, Q);
    pa.place(P, Q);
    const world = [0, 0, 0];
    const tumble = startTumble(pa, v.puppet.character, { car: v.id, clip: v.clip, seatAnchors: v.seat, velocity, outward: outwardOf(pa.frame, v.seat),
      follow(dx, dz) { world[0] += dx; world[2] += dz; } });
    if (tumble) {
      // the puppet's root is in the world: its frame is the world point under the body
      const r = v.puppet.character.root.position;
      world[0] = r.x; world[2] = r.z;
      Object.assign(tumble, { world, ground: P[1] });
      v.tumble = tumble;
      return;
    }
    // canned: restart the fall on its own clock (no longer the attacker's follower) in a frame of its own
    pa.setFrame([...pa.frame.position], [...pa.frame.quaternion]);
    pa.play(v.clip, v.seat, { blend: 0.1, speed: 1, startAt: pa.t, onEvent: () => {} });
    v.velocity = velocity;
  }

  function dropVictim() {
    if (!victim) return;
    endTumble(victim.tumble);
    victim.puppet.release();
    victim = null;
  }

  // ---------------------------------------------------------------- extraction (puppet attacker, player victim)
  /**
   * Police extraction (or a thief's carjack) of the seated player: a puppet walks from `from` ({ position, yaw }) to the
   * player's door and drags the player out; the player plays the jacked clip as the follower of the puppet's 'jack'.
   * onRelease fires at the attacker's release marker (gameplay frees the seat), onDone(position, yaw) once the player
   * has landed and got up. The attacker stays where the pull left it until the next action or cancel().
   */
  function extracted({ id, modelId, from, look = 0, pool = puppets, onRelease, onDone }) {
    const a = action;
    if (!a || a.kind !== 'seated' || a.id !== id || !pool || !frameFor(id)) return false;
    const puppet = pool.take(look);
    if (!puppet) return false;
    dropAttacker();
    const pa = puppet.actor, seatAnchors = a.seat;
    pa.stop(0);
    pa.setFrame(actor.frame.position, actor.frame.quaternion);
    pa.setRoot(from.position, from.yaw);
    const target = toWorld(pa.frame, seatAnchors.point('approach', pa.doorState, W), [0, 0, 0]);
    target[1] = from.position[1];
    if (Math.hypot(target[0] - from.position[0], target[2] - from.position[2]) > APPROACH_SKIP) {
      pa.walkTo(target, yawOf(pa.frame.quaternion) + seatAnchors.data.approachYaw);
    }
    action = { kind: 'extract', id, modelId, seat: seatAnchors, door: seatAnchors.data.door, phase: 'extract-walk', onRelease, onDone,
      events: [], elapsed: 0 };
    attacker = { puppet, id };
    return true;
  }

  /** Step the attacker puppet before the player (the leader of the pair updates first). False: the car is gone. */
  function stepAttacker(a, dt) {
    const pa = attacker.puppet.actor;
    if (!frameFor(attacker.id, pa)) return false;
    pa.doorState.doorFraction = doorFraction(attacker.id, a.door ?? attacker.door);
    if (a.kind === 'extract' && a.phase === 'extract-walk') {
      a.elapsed += dt;
      // a blocked walk (a wall, the car's own body) gives up after a few seconds and pulls from where it stands
      if (!pa.walking || a.elapsed > 6) {
        a.phase = 'extract';
        attacker.door = a.door;
        const role = roleOf(a.seat);
        playPair(pa, actor, { seat: a.seat, leaderClip: 'jack', followerClip: ROLE_CLIPS[role].jacked,
          leaderOpts: { from: { position: pa.root.position, yaw: pa.root.yaw }, blend: 0.3, speed: JACK_SPEED,
            onEvent(event) {
              emitEvent(a, event);
              if (event.name === 'release') a.onRelease?.();
            } },
          followerOpts: { blend: 0.25, speed: JACK_SPEED } });
      }
    }
    pa.update(dt);
    if (a.kind === 'extract' && a.phase === 'extract' && pa.acting && !pa.done && pa.runner.clip?.curves?.door) {
      setDoor(attacker.id, a.door, pa.runner.curve('door', pa.doorState.doorFraction));
    }
    pa.placement(P, Q);
    pa.place(P, Q);
    pa.apply();
    return true;
  }

  function dropAttacker() {
    if (!attacker) return;
    attacker.puppet.release();
    attacker = null;
  }

  function cancel() {
    const a = action;
    if (a?.door && a.kind !== 'seated') setDoor(a.id, a.door, 0);
    if (a?.tumble) { endTumble(a.tumble); a.tumble = null; }
    dropVictim();
    dropAttacker();
    finish();
    return a;
  }

  return {
    enter, enterMoving, seat, exit, stepOut, jack, bail, extracted, cancel,
    /** The drawn door of a moving transfer (the core keeps doors shut on a moving car): { door, fraction } or null. */
    swingDoor(id) { return swing?.id === id && swing.fraction > 0 ? { door: swing.door, fraction: swing.fraction } : null; },
    /** B1 name of swingDoor (the bail's swing-out). */
    bailDoor(id) { return this.swingDoor(id); },
    /** Per-frame work that is not rendering (carjack start gate). */
    tick() { if (action?.phase === 'jack-walk') updateJackStart(); },
    setTier(name) { quality = name; actor?.setTier(name); puppets?.setTier?.(name); },
    get action() { return action; },
    get kind() { return action?.kind ?? null; },
    get phase() { return action?.phase ?? null; },
    /** True while an action (not the seated loop) owns the player: driving input waits, quick-save refuses. */
    get transferring() { return Boolean(action && action.kind !== 'seated') || Boolean(victim); },
    /**
     * The car must wait for the player's input: an action owns the player, or a pulled occupant still plays in the car's
     * frame. A B11 victim thrown clear of a moving car tumbles in the world, so the attacker drives off at once.
     */
    get holdsCar() { return Boolean(action && action.kind !== 'seated') || Boolean(victim && !victim.detached); },
    /** B11: the transfer is on a moving car (the car coasts instead of braking while it plays). */
    get movingTransfer() { return Boolean(action?.moving && action.kind !== 'seated'); },
    get active() { return Boolean(action) || Boolean(victim) || Boolean(attacker); },
    /** The puppet that pulled the player out (police extraction) is still standing at the car. */
    get attacker() { return Boolean(attacker); },
    get seated() { return action?.kind === 'seated'; },
    get contact() { return Boolean(action?.contact); },
    get victim() { return Boolean(victim); },
    get actor() { return actor; },
    /** World root of the avatar while an action owns it (the run-up and running clips move it with the car). */
    position(out = [0, 0, 0]) {
      if (!actor || !action) return null;
      if (action.phase === 'match' || action.phase === 'jack-match') { const p = actor.root.position; out[0] = p[0]; out[1] = p[1]; out[2] = p[2]; return out; }
      actor.placement(out, S4);
      return out;
    },
    debug() {
      return action && { kind: action.kind, phase: action.phase, id: action.id, door: action.door, seat: action.seat?.id,
        t: actor?.t ?? 0, clip: actor?.clip?.name ?? null, events: [...(action.events ?? [])], victim: Boolean(victim),
        tier: actor?.tier ?? quality, moving: Boolean(action.moving), tumble: Boolean(action.tumble || victim?.tumble),
        ragdoll: Boolean(action.tumble?.reactor.ragdollActive || victim?.tumble?.reactor.ragdollActive),
        groundSpeed: actor?.groundSpeed ?? 0, match: action.phase === 'match' || action.phase === 'jack-match' ? action.elapsed : null };
    },
    dispose() { cancelRest?.(); cancel(); },
  };
}
