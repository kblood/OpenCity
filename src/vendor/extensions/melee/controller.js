import { eventsBetween } from '../anim-graph/index.js';

const strike = (duration, open, close, cost, reach, arc, damage, impulse, height) => Object.freeze({
  duration, cost, reach, arc, damage, impulse, height,
  events: Object.freeze([{ name: 'contact-open', t: open }, { name: 'contact-close', t: close }]),
});

export const MOVES = Object.freeze({
  jab: strike(.42, .145, .218, 9, 1.24, .81, 11, 3.8, 1.30),
  cross: strike(.52, .195, .282, 14, 1.32, .78, 16, 5.1, 1.28),
  hook: strike(.64, .268, .36, 21, 1.19, .51, 22, 6.9, 1.36),
  kick: strike(.81, .335, .437, 28, 1.58, .77, 25, 8.6, .95),
  whip: strike(.59, .25, .334, 19, 1.21, .59, 20, 6.5, 1.27),
  takedown: strike(.94, .36, .44, 24, 1.16, .60, 16, 0, .64),
  dodge: Object.freeze({ duration: .39, cost: 16,
    events: Object.freeze([{ name: 'evade-open', t: .035 }, { name: 'evade-close', t: .255 }]) }),
});
export const MELEE_TIERS = Object.freeze({
  HIGH: { fighters: 4, poseHz: 90 }, MEDIUM: { fighters: 3, poseHz: 60 },
  LOW: { fighters: 2, poseHz: 45 }, MINIMAL: { fighters: 1, poseHz: 30 },
});

const STEP = 1 / 180;
export const MAX_MELEE_FRAME = .1;
const REGEN_DELAY = .42;
const REGEN = 30;

/** Timeline and defense state. The host supplies the query, applies damage and owns locomotion. */
export function createMelee({ contact = () => false } = {}) {
  let action = null, serial = 0, time = 0, remainder = 0;
  let energy = 100, readyAt = 0, stagger = 0, blocking = false;

  function spend(amount) {
    energy = Math.max(0, energy - amount);
    readyAt = REGEN_DELAY;
  }

  const api = {
    get action() { return action; },
    get stamina() { return Math.min(100, energy + Math.max(0, time - readyAt) * REGEN); },
    get staggered() { return stagger > 0; },
    get blocking() { return blocking; },
    get active() { return Boolean(action || blocking || stagger || api.stamina < 100); },
    start(kind, side = 1) {
      const move = Object.hasOwn(MOVES, kind) ? MOVES[kind] : null;
      if (!move || action || stagger || api.stamina < move.cost) return false;
      energy = api.stamina;
      time = 0;
      spend(move.cost);
      blocking = false;
      action = { id: ++serial, kind, side, t: 0, move, window: false, evading: false, landed: false };
      return true;
    },
    guard(held) {
      blocking = Boolean(held && !action && !stagger && api.stamina > 0);
    },
    interrupt(seconds = 0) {
      action = null;
      blocking = false;
      stagger = Math.max(stagger, seconds);
    },
    receive({ damage, impulse }, facing = -1) {
      if (action?.evading) return { evaded: true, damage: 0, impulse: 0 };
      if (!blocking || facing < .36) return { damage, impulse };
      const cost = 8 + damage * .92;
      energy = api.stamina;
      time = 0;
      spend(cost);
      if (energy <= 0) {
        api.interrupt(.64);
        return { broken: true, damage: damage * .72, impulse: Math.max(impulse, 5.5) };
      }
      return { blocked: true, damage: damage * .12, impulse: 0 };
    },
    /** Account for time that the host slept with no action or guard to advance. */
    rest(elapsed) {
      if (!action && !stagger && !blocking && energy < 100 && Number.isFinite(elapsed) && elapsed > 0) time += elapsed;
    },
    update(dt) {
      if (!api.active || !Number.isFinite(dt) || dt <= 0) return false;
      const before = action;
      const elapsed = Math.min(dt, MAX_MELEE_FRAME);
      time += elapsed;
      stagger = Math.max(0, stagger - elapsed);
      if (!action) { remainder = 0; return false; }
      remainder += elapsed;
      while (remainder + 1e-9 >= STEP && action) {
        remainder -= STEP;
        const swing = action;
        const previous = swing.t;
        swing.t = Math.min(swing.move.duration, previous + STEP);
        eventsBetween(swing.move, previous, swing.t + 1e-9, event => {
          if (event.name === 'contact-open') swing.window = true;
          if (event.name === 'contact-close') swing.window = false;
          if (event.name === 'evade-open') swing.evading = true;
          if (event.name === 'evade-close') swing.evading = false;
        });
        if (swing.window && !swing.landed) swing.landed = Boolean(contact(swing));
        if (action === swing && swing.t >= swing.move.duration) action = null;
      }
      if (!action) remainder = 0;
      return Boolean(before || action);
    },
    reset() {
      api.interrupt();
      time = remainder = readyAt = stagger = 0;
      energy = 100;
    },
  };
  return api;
}

export function targetAngle(from, yaw, to) {
  const turn = Math.atan2(to.x - from.x, to.z - from.z) - yaw;
  return Math.atan2(Math.sin(turn), Math.cos(turn));
}

/** Soft-lock candidates are nearest around the view heading. Cycling proceeds screen-left to right. */
export function selectMeleeTarget(candidates, from, yaw, current, cycle = false) {
  const ranked = candidates.map(target => ({
    target, angle: targetAngle(from, yaw, target.position),
    distance: Math.hypot(target.position.x - from.x, target.position.z - from.z),
  })).filter(item => item.distance <= 4 && Math.abs(item.angle) <= 1.15);
  if (!ranked.length) return null;
  if (cycle) {
    ranked.sort((a, b) => b.angle - a.angle || a.distance - b.distance);
    return ranked[(ranked.findIndex(item => item.target.id === current) + 1) % ranked.length].target;
  }
  return (ranked.find(item => item.target.id === current) ??
    ranked.sort((a, b) => a.distance + Math.abs(a.angle) * 1.8 - b.distance - Math.abs(b.angle) * 1.8)[0]).target;
}
