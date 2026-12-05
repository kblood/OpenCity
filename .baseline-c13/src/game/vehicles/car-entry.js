// B1: the player's animated vehicle transfers. Gameplay (seat claims, releases, carjack ejection) stays in interaction.js,
// carjack.js and vehicles/index.js; this controller plays the matching anim-graph actions (car-actions.js) on the player's
// avatar and on short-lived victim / attacker puppets, drives each action's door from the clip's door curve, and calls
// back at the gameplay markers. While it owns the avatar the player's capsule stays suspended (player.setSeated) and the
// avatar is placed by the action, so the camera follows the animated root.
//
// Player phases: walk (approach the door) -> enter -> seated (looping idle, hands on the wheel grips) -> exit | bail |
// jacked. A paired carjack runs the player as leader ('jack', then the entry from the clip's sit point) and a puppet as
// the dragged-out occupant; police extraction and NPC carjacks run a puppet attacker against the seated player.
import { anchorSeat, createCarActor, playPair, ROLE_CLIPS, roleOf, yawOf } from './car-actions.js';

export const ENTER_SPEED = 1.45;
export const EXIT_SPEED = 1.5;
export const JACK_SPEED = 1.15;
const APPROACH_SKIP = 0.4;
// bail: the exit clip from the leg swinging out, played fast for BAIL_OUT seconds, then the fall and get-up
const BAIL_FROM = 1.35, BAIL_SPEED = 2.6, BAIL_OUT = 0.42;

const P = [0, 0, 0], Q = [0, 0, 0, 1], W = [0, 0, 0];

/** Car-local point -> world through a { position, quaternion } frame. */
export function toWorld(frame, p, out = [0, 0, 0]) {
  const [qx, qy, qz, qw] = frame.quaternion, [x, y, z] = p;
  const ix = qw * x + qy * z - qz * y, iy = qw * y + qz * x - qx * z, iz = qw * z + qx * y - qy * x, iw = -qx * x - qy * y - qz * z;
  out[0] = ix * qw + iw * -qx + iy * -qz - iz * -qy + frame.position[0];
  out[1] = iy * qw + iw * -qy + iz * -qx - ix * -qz + frame.position[1];
  out[2] = iz * qw + iw * -qz + ix * -qy - iy * -qx + frame.position[2];
  return out;
}

/**
 * createCarEntry({ player, carState(id) -> { position, quaternion, modelId } | null, setDoor(id, door, fraction),
 *   doorFraction(id, door), tier, puppets }) -> controller.
 */
export function createCarEntry({ player, carState, setDoor, doorFraction, tier = 'MEDIUM', puppets = null, onEvent = () => {} }) {
  let actor = null, cancelRest = null, quality = tier;
  let action = null;
  let victim = null; // { puppet, id, onDone }: the occupant the player drags out
  let attacker = null; // { puppet, id }: the officer (or thief) who drags the player out
  const hook = { render, get kind() { return action?.kind ?? null; } };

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

  function begin(next) {
    if (next.kind !== 'extract') dropAttacker();
    action = next;
    player.setRider(hook);
    return true;
  }

  function finish() {
    action = null;
    actor?.stop(0);
    player.setRider(null);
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
    onEvent({ kind: a.kind, id: a.id, door: a.door, name: event.name });
    if (a.kind === 'enter' && event.name === 'seat_contact') a.contact = true;
    if (a.kind === 'jack' && event.name === 'release') a.onRelease?.();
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
   * Bail out of a moving car through seatId's door: swing out (the end of the exit clip, fast), then tumble along the road
   * with the car's momentum (the victim's fall and get-up from the carjack clip) and hand back on foot. slide(from, to)
   * returns how far (0..1) the body may slide before it meets a wall.
   */
  function bail({ id, modelId, seatId, velocity, slide = () => 1, onDone }) {
    const seatAnchors = anchorSeat(modelId, seatId);
    if (!seatAnchors || !frameFor(id, ensureActor())) return false;
    begin({ kind: 'bail', id, modelId, seat: seatAnchors, door: seatAnchors.data.door, phase: 'out', onDone, slide,
      velocity: [velocity[0], 0, velocity[2]], elapsed: 0, events: [] });
    actor.doorState.doorFraction = 0.7;
    actor.play(ROLE_CLIPS[roleOf(seatAnchors)].exit, seatAnchors, { blend: 0.1, speed: BAIL_SPEED, startAt: BAIL_FROM,
      onEvent: event => emitEvent(action, event) });
    return true;
  }

  function stepBail(a, dt) {
    a.elapsed += dt;
    if (a.phase === 'out') {
      if (!frameFor(a.id)) return false;
      actor.doorState.doorFraction = Math.min(0.75, a.elapsed * 3);
      if (a.elapsed < BAIL_OUT) return true;
      // leave the car: the action frame continues with the car's momentum and slows like a body on asphalt
      a.phase = 'tumble';
      const fall = ROLE_CLIPS[roleOf(a.seat)].jacked;
      actor.play(fall, a.seat, { blend: 0.18, speed: 1.15, startAt: actor.actions()[fall].events.find(e => e.name === 'release')?.t ?? 2.6,
        onEvent: event => emitEvent(action, event) });
      return true;
    }
    const v = a.velocity, f = actor.frame.position;
    const nx = f[0] + v[0] * dt, nz = f[2] + v[2] * dt;
    const k = a.slide([f[0], f[1], f[2]], [nx, f[1], nz]);
    f[0] += (nx - f[0]) * k; f[2] += (nz - f[2]) * k;
    const decay = Math.exp(-(k < 1 ? 30 : 2.4) * dt);
    v[0] *= decay; v[2] *= decay;
    return true;
  }

  function render(dt, group, inner) {
    const a = action;
    if (!a || !actor) return;
    if (a.kind === 'bail') {
      if (!stepBail(a, dt)) { cancel(); return; }
    } else if (!frameFor(a.id)) { cancel(); return; }
    if (a.kind !== 'bail') actor.doorState.doorFraction = doorFraction(a.id, a.door);
    if (a.phase === 'walk' && !actor.walking) startEnter();
    if (attacker && !stepAttacker(a, dt)) { cancel(); return; }
    actor.update(dt);
    if (a.kind !== 'seated' && a.kind !== 'bail' && a.kind !== 'extract' && actor.acting && actor.runner.clip?.curves?.door) {
      setDoor(a.id, a.door, actor.runner.curve('door', actor.doorState.doorFraction));
    }
    if (victim) renderVictim(dt);
    if (a.phase === 'enter' && actor.done) {
      setDoor(a.id, a.door, 0);
      a.phase = 'seated';
      a.kind = 'seated';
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
      actor.placement(P, Q);
      const yaw = actor.yaw;
      action = null;
      a.onDone?.([P[0], P[1], P[2]], yaw);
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
   */
  function jack({ id, modelId, entrySeat, claimSeat = entrySeat, occupant = null, ready = () => true, onPull, onRelease, onPulled, onSeated,
    onVictimDone, start = null, chain = true, onDone }) {
    const seatAnchors = anchorSeat(modelId, entrySeat);
    if (!seatAnchors || !frameFor(id, ensureActor())) return false;
    const pose = start ?? { position: player.getPose().position, yaw: player.facing };
    actor.stop(0);
    actor.setRoot(pose.position, pose.yaw);
    const a = { kind: 'jack', id, modelId, seat: seatAnchors, claim: anchorSeat(modelId, claimSeat) ?? seatAnchors, door: seatAnchors.data.door,
      phase: 'jack-walk', occupant, ready, onPull, onRelease, onPulled, onSeated: onSeated ?? (() => {}), onVictimDone, events: [], chain, onDone };
    begin(a);
    const target = toWorld(actor.frame, seatAnchors.point('approach', actor.doorState, W), [0, 0, 0]);
    target[1] = pose.position[1];
    if (Math.hypot(target[0] - pose.position[0], target[2] - pose.position[2]) > APPROACH_SKIP) {
      actor.walkTo(target, yawOf(actor.frame.quaternion) + seatAnchors.data.approachYaw);
    }
    return true;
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
    if (!frameFor(v.id, pa)) { dropVictim(); return; }
    pa.update(dt);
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

  function dropVictim() {
    if (!victim) return;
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
    dropVictim();
    dropAttacker();
    finish();
    return a;
  }

  return {
    enter, seat, exit, jack, bail, extracted, cancel,
    /** Visual door fraction while a bail swings the door of a moving car (the core keeps it shut above walking pace). */
    bailDoor(id) { return action?.kind === 'bail' && action.phase === 'out' && action.id === id ? { door: action.door, fraction: actor.doorState.doorFraction } : null; },
    /** Per-frame work that is not rendering (carjack start gate). */
    tick() { if (action?.phase === 'jack-walk') updateJackStart(); },
    setTier(name) { quality = name; actor?.setTier(name); puppets?.setTier?.(name); },
    get action() { return action; },
    get kind() { return action?.kind ?? null; },
    get phase() { return action?.phase ?? null; },
    /** True while an action (not the seated loop) owns the player: driving input waits, quick-save refuses. */
    get transferring() { return Boolean(action && action.kind !== 'seated') || Boolean(victim); },
    get active() { return Boolean(action) || Boolean(victim) || Boolean(attacker); },
    /** The puppet that pulled the player out (police extraction) is still standing at the car. */
    get attacker() { return Boolean(attacker); },
    get seated() { return action?.kind === 'seated'; },
    get contact() { return Boolean(action?.contact); },
    get victim() { return Boolean(victim); },
    get actor() { return actor; },
    debug() {
      return action && { kind: action.kind, phase: action.phase, id: action.id, door: action.door, seat: action.seat?.id,
        t: actor?.t ?? 0, clip: actor?.clip?.name ?? null, events: [...(action.events ?? [])], victim: Boolean(victim),
        tier: actor?.tier ?? quality };
    },
    dispose() { cancelRest?.(); cancel(); },
  };
}
