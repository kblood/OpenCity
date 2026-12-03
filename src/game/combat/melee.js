import * as THREE from 'three';
import { createMelee, createMeleeReaction, MAX_MELEE_FRAME, MELEE_TIERS, MOVES, selectMeleeTarget, targetAngle } from '../../vendor/extensions/melee/index.js';
import { COLLISION } from '../physics.js';

export const meleeDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
export const facing = (a, yaw, b) => Math.cos(targetAngle(a, yaw, b));

export function inStrike(from, yaw, to, attack) {
  return Math.abs(from.y - to.y) < .75 && meleeDistance(from, to) <= attack.move.reach &&
    facing(from, yaw, to) >= attack.move.arc;
}

export function createCityMelee({ player, physics, vehicles, ambientTrace, input, pedestrians, damagePlayer, emit }) {
  const reaction = createMeleeReaction({ stability: { destabilizedAt: 1.6, downAt: 4.1, decay: .9 } });
  const from = new THREE.Vector3(), to = new THREE.Vector3();
  let time = 0, tier = 'MEDIUM', selected = null, pending = null, dart = 1;
  let combo = 0, comboUntil = 0, assaultUntil = 0, lastResistance = -Infinity, policeContact = -Infinity;
  let reactionFrame = null, reactionActive = false;
  const stats = { swings: 0, landed: 0, blocks: 0, dodges: 0, breaks: 0, policeHits: 0 };
  const fighter = createMelee({ contact: swing => {
    if (swing.checkedAt === time) return false;
    swing.checkedAt = time;
    const source = player.visual;
    selected ??= acquire(false, swing.kind === 'takedown');
    const target = selected && pedestrians().melee.target(selected.id, selected.generation);
    const yaw = target ? Math.atan2(target.position.x - source.x, target.position.z - source.z) : player.viewYaw;
    const height = swing.move.height;
    from.copy(source).y += height;
    if (target && inStrike(source, yaw, target.position, swing) &&
        target.downed === (swing.kind === 'takedown')) {
      to.set(target.position.x, target.position.y + height, target.position.z);
      const barrier = obstacle(from, to);
      if (barrier) return surfaceHit(barrier, swing);
      const direction = [Math.sin(yaw), .09, Math.cos(yaw)];
      const landed = pedestrians().melee.strike(target, swing, source, direction, time);
      if (landed) {
        stats.landed++;
        assaultUntil = time + 55;
      }
      return landed;
    }
    to.copy(from).add(new THREE.Vector3(Math.sin(yaw) * swing.move.reach, 0, Math.cos(yaw) * swing.move.reach));
    const barrier = obstacle(from, to);
    return barrier ? surfaceHit(barrier, swing) : false;
  } });

  function obstacle(a, b) {
    const wall = physics.raycast(a.toArray(), b.toArray(), { mask: COLLISION.city });
    const own = vehicles.trace(a, b), traffic = ambientTrace?.(a, b);
    const vehicle = !own || traffic?.distanceM < own.distanceM ? traffic : own;
    if (vehicle && (!wall || vehicle.distanceM < wall.distanceM)) {
      return { ...vehicle, surface: vehicle.surface === 'glass' ? 'glass' : 'metal' };
    }
    return wall && { ...wall, surface: wall.surface ?? 'concrete' };
  }

  function surfaceHit(hit, swing) {
    emit('combat:melee-contact', { position: hit.point, surface: hit.surface, kind: swing.kind });
    return true;
  }

  function acquire(cycle, downed = false) {
    const source = player.visual;
    const options = pedestrians().melee.nearby(source).filter(target => {
      if (target.downed !== downed || Math.abs(target.position.y - source.y) > .75) return false;
      from.copy(source).y += .8;
      to.set(target.position.x, target.position.y + .8, target.position.z);
      return !obstacle(from, to);
    });
    selected = selectMeleeTarget(options, source, player.viewYaw, selected?.id, cycle);
    return selected;
  }

  function start(kind, armed) {
    if (reaction.state !== 'standing' || !kind) return;
    if (kind === 'dodge') {
      dart = input.side ? -Math.sign(input.side) : -dart;
      if (fighter.start(kind, dart)) lastResistance = time;
      return;
    }
    if (kind === 'punch') kind = time < comboUntil ? ['jab', 'cross', 'hook'][combo] : 'jab';
    if (kind === 'whip' && !armed) return;
    if (kind === 'takedown' && (!acquire(false, true) ||
        meleeDistance(selected.position, player.visual) > MOVES.takedown.reach)) return;
    if (!fighter.start(kind)) return;
    if (kind !== 'takedown') acquire(false);
    if (kind === 'jab' || kind === 'cross' || kind === 'hook') {
      combo = (['jab', 'cross', 'hook'].indexOf(kind) + 1) % 3;
      comboUntil = time + 1.1;
    }
    lastResistance = time;
    stats.swings++;
    emit('combat:melee-swing', { kind, source: 'player', id: selected?.id ?? null });
  }

  const api = {
    action(code) {
      switch (code) {
        case 'KeyN': pending = 'kick'; break;
        case 'KeyP': pending = 'dodge'; break;
        case 'KeyI': pending = 'whip'; break;
        case 'KeyC': pending = 'takedown'; break;
        case 'Tab': pending = 'cycle'; break;
        default: return false;
      }
      return true;
    },
    setQuality(next) { tier = next; },
    get active() { return Boolean(fighter.action || fighter.blocking || fighter.staggered || reactionActive); },
    get hud() { return selected ? 'Locked · ' + Math.floor(fighter.stamina) + ' stamina' : Math.floor(fighter.stamina) + ' stamina'; },
    get resistingArrest() { return api.assault && time - lastResistance < 3 && time - policeContact > 1.5; },
    get assault() { return time < assaultUntil; },
    get opponent() { return fighter.action && !fighter.action.landed ? fighter.action : null; },
    get downed() { return reaction.state === 'downed' || reaction.state === 'recovering'; },
    receive(actor, swing) {
      if (swing.checkedAt === time) return false;
      swing.checkedAt = time;
      const at = player.visual;
      const source = actor.agent.position;
      if (api.downed || !inStrike(source, actor.yaw, at, swing)) return false;
      from.set(source.x, source.y + swing.move.height, source.z);
      to.copy(at).y += swing.move.height;
      if (obstacle(from, to)) return false;
      const result = fighter.receive(swing.move, facing(at, player.facing, source));
      if (result.evaded) { stats.dodges++; return true; }
      if (result.blocked) stats.blocks++;
      if (result.broken) stats.breaks++;
      if (actor.guard) { policeContact = time; stats.policeHits++; }
      if (result.impulse) {
        const angle = targetAngle(at, player.facing, source);
        const impact = reaction.hit({ impulse: result.impulse, direction: [-Math.sin(angle), 0, -Math.cos(angle)] });
        reactionActive = true;
        if (impact.state !== 'standing') fighter.interrupt(result.broken ? .64 : .21);
      }
      damagePlayer(result.damage * .53, actor.guard ? 'police-melee' : 'fight');
      emit('combat:melee-contact', { position: to.toArray(), surface: result.blocked ? 'guard' : 'body', kind: swing.kind });
      return true;
    },
    tick(now, dt, enabled, armed, pressed, blocked, reloading) {
      fighter.rest(now - time - Math.min(dt, MAX_MELEE_FRAME));
      time = now;
      if (!enabled) {
        fighter.interrupt();
        pending = selected = null;
        player.setMelee(null);
        return false;
      }
      if (pressed && !armed) pending = 'punch';
      if (pending === 'cycle' && !armed && blocked && !fighter.action) {
        acquire(true);
        pending = null;
      }
      else if (pending && !fighter.action && (!armed || pending === 'whip' || pending === 'dodge')) {
        if (!reloading) start(pending, armed);
        pending = null;
      } else if (fighter.action && fighter.action.t < fighter.action.move.duration - .17 || armed) pending = null;
      const before = fighter.blocking;
      const guard = !armed && blocked && reaction.state === 'standing';
      fighter.guard(guard);
      if (fighter.blocking && !before && !fighter.action) acquire(false);
      if (!fighter.blocking && !fighter.action) selected = null;
      const dirty = fighter.update(dt) || before !== fighter.blocking;
      if (reactionActive) {
        reactionFrame = reaction.update(dt);
        reactionActive = reactionFrame.active || reactionFrame.state !== 'standing';
      }
      const target = selected && pedestrians().melee.target(selected.id, selected.generation);
      if (target && !fighter.action && meleeDistance(target.position, player.visual) > 4) selected = null;
      const direction = target ? Math.atan2(target.position.x - player.visual.x, target.position.z - player.visual.z) : player.viewYaw;
      const dodge = fighter.action?.kind === 'dodge' && fighter.action.t < .265 ? fighter.action.side : 0;
      player.setMelee(api.active ? { action: fighter.action, blocking: fighter.blocking,
        staggered: fighter.staggered || reactionFrame?.state === 'destabilized',
        reaction: reactionFrame?.state, collapse: reactionFrame?.collapse, offsets: reactionFrame?.offsets,
        tier, yaw: direction, dodge,
        slowed: Boolean(fighter.action || fighter.blocking), immobilized: api.downed || fighter.staggered } : null);
      return dirty || api.active;
    },
    interrupt() {
      fighter.interrupt();
      selected = pending = null;
    },
    reset() {
      api.interrupt();
      fighter.reset();
      reaction.reset();
      reactionFrame = null;
      reactionActive = false;
      lastResistance = policeContact = comboUntil = assaultUntil = 0;
      player.setMelee(null);
    },
    stats: () => ({ ...stats, stamina: fighter.stamina, move: fighter.action?.kind ?? null,
      elapsed: fighter.action?.t ?? 0, blocking: fighter.blocking, target: selected?.id ?? null,
      reaction: reaction.state, fighterLimit: MELEE_TIERS[tier].fighters }),
  };
  return api;
}
