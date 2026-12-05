// GameSystems perception extension: one shared channel through which every NPC kind notices the world.
//
// Producers emit stimuli (a gunshot, a drawn weapon, a crash, an insult). Perceivers (pedestrians, officers, drivers,
// animals) are visited a slice at a time and test the live stimuli against their hearing radius and view cone, with
// line of sight from an injected raycast under a per-step ray budget. A notice above the perceiver's threshold becomes
// a short witness record in its memory and one onPerceive callback; reactions (fleeing, barks, reports) belong to the
// consumer. Sight confidence uses the ai extension's sightRate (the guard model), so a pedestrian witness and a guard
// judge distance, periphery and darkness the same way.
//
// Pure: no three.js, DOM, clock or Math.random. Time advances by step(dt).
import { PERCEPTION_DEFAULTS, sightRate } from '../ai/perception.js';
import { createSpatialHash } from './spatial.js';
import { STIMULUS_KINDS, PERCEIVER_PROFILES, PERCEPTION_BUDGETS } from './stimuli.js';

const DEG = Math.PI / 180;
const TIERS = ['minimal', 'low', 'mid', 'high'];
const EYE = 1.6;

/**
 * Options: quality ('minimal'|'low'|'mid'|'high'), cellSize (m), raycast(from, to) -> truthy when blocked (optional),
 * onPerceive(event) (optional; event = { perceiver, stimulus, strength, sense: 'sight'|'hearing', distance }),
 * kinds / profiles / budgets to extend or override the tables.
 */
export function createPerceptionSystem({ quality = 'high', cellSize = 16, raycast = null, onPerceive = null,
  kinds = {}, profiles = {}, budgets = {} } = {}) {
  const KINDS = { ...STIMULUS_KINDS, ...kinds };
  const PROFILES = { ...PERCEIVER_PROFILES, ...profiles };
  const BUDGETS = { ...PERCEPTION_BUDGETS, ...budgets };
  if (!TIERS.includes(quality)) throw new RangeError(`Unknown quality: ${quality}`);
  let tier = quality, budget = BUDGETS[tier];
  const perceivers = new Map(), order = [], hash = createSpatialHash(cellSize);
  const stimuli = [];          // live stimuli, oldest first
  const byKey = new Map();     // continuous key -> stimulus
  const listeners = new Set(onPerceive ? [onPerceive] : []);
  let clock = 0, seq = 0, cursor = 0, light = 1, visibility = 1;
  const stats = { steps: 0, visits: 0, checks: 0, rays: 0, deferred: 0, notices: 0, emitted: 0, dropped: 0 };
  const eye = { x: 0, y: 0, z: 0 }, target = { x: 0, y: 0, z: 0 };
  const sightCfg = new Map();
  const cfgFor = profile => {
    let cfg = sightCfg.get(profile);
    if (!cfg) sightCfg.set(profile, cfg = { ...PERCEPTION_DEFAULTS, sightRange: profile.sightRange, nearRange: Math.min(8, profile.sightRange * 0.3) });
    return cfg;
  };

  function addPerceiver(id, { x = 0, y = 0, z = 0, yaw = 0, profile = 'pedestrian', data = null, eyeHeight = EYE } = {}) {
    if (perceivers.has(id)) throw new Error(`Duplicate perceiver: ${id}`);
    const p = PROFILES[profile];
    if (!p) throw new RangeError(`Unknown perceiver profile: ${profile}`);
    const perceiver = { id, x, y, z, yaw, eyeHeight, profile: p, profileName: profile, data, cos: Math.cos(p.halfAngle * DEG),
      seen: 0, noticed: new Map(), memory: [], enabled: true };
    perceivers.set(id, perceiver);
    order.push(perceiver);
    hash.set(id, x, z, perceiver);
    return perceiver;
  }
  function removePerceiver(id) {
    const p = perceivers.get(id);
    if (!p) return false;
    perceivers.delete(id);
    const i = order.indexOf(p);
    order[i] = order[order.length - 1];
    order.pop();
    if (cursor > order.length) cursor = 0;
    hash.remove(id);
    return true;
  }
  /** Move a perceiver (cheap; call when it moves, at any rate). */
  function move(id, x, y, z, yaw) {
    const p = perceivers.get(id);
    if (!p) return null;
    p.x = x; p.y = y; p.z = z;
    if (yaw !== undefined) p.yaw = yaw;
    hash.set(id, x, z, p);
    return p;
  }

  /**
   * Emit a stimulus: { kind, x, y, z (or position [x,y,z] / {x,y,z}), sourceId, key, radius, sight, salience, duration,
   * data }. `key` makes it continuous: re-emitting the same key refreshes the live one instead of adding another.
   * Returns the live stimulus (or null when the kind is unknown).
   */
  function emit(input) {
    const kind = KINDS[input.kind];
    if (!kind) return null;
    const pos = input.position;
    const x = input.x ?? pos?.x ?? pos?.[0] ?? 0, y = input.y ?? pos?.y ?? pos?.[1] ?? 0, z = input.z ?? pos?.z ?? pos?.[2] ?? 0;
    const duration = input.duration ?? kind.duration;
    const key = input.key ?? null;
    let s = key != null ? byKey.get(key) : null;
    if (s) {
      s.x = x; s.y = y; s.z = z; s.expires = clock + duration; s.data = input.data ?? s.data;
      return s;
    }
    while (stimuli.length >= budget.maxStimuli) { const old = stimuli.shift(); if (old.key != null) byKey.delete(old.key); stats.dropped++; }
    s = { id: ++seq, kind: input.kind, x, y, z, sourceId: input.sourceId ?? null, key,
      radius: input.radius ?? kind.radius, sight: input.sight ?? kind.sight, salience: input.salience ?? kind.salience,
      threat: input.threat ?? kind.threat, occlude: input.occlude ?? kind.occlude, crime: Boolean(input.crime ?? kind.crime),
      at: clock, expires: clock + duration, data: input.data ?? null };
    stimuli.push(s);
    if (key != null) byKey.set(key, s);
    stats.emitted++;
    return s;
  }

  function remember(p, s, strength, sense, d) {
    const memory = p.memory;
    let record = null;
    for (let i = 0; i < memory.length; i++) if (memory[i].stimulusId === s.id) { record = memory[i]; break; }
    if (!record) {
      if (memory.length >= p.profile.memory) memory.shift();
      record = { stimulusId: s.id, kind: s.kind, sourceId: s.sourceId, x: s.x, y: s.y, z: s.z, threat: s.threat, crime: s.crime,
        strength, sense, at: clock, distance: d };
      memory.push(record);
    } else { record.x = s.x; record.z = s.z; record.at = clock; record.strength = Math.max(record.strength, strength); }
    return record;
  }

  // One perceiver against one stimulus. Returns the strength (0: not noticed, -1: deferred for lack of rays).
  function test(p, s) {
    if (s.sourceId != null && s.sourceId === p.id) return 0;
    const dx = s.x - p.x, dz = s.z - p.z, d = Math.hypot(dx, dz);
    stats.checks++;
    let hearing = 0, sight = 0;
    const radius = s.radius * p.profile.hearing;
    if (radius > 0 && d <= radius) hearing = 1 - d / radius;
    const range = Math.min(s.sight, p.profile.sightRange) * visibility;
    let deferred = false;
    if (range > 0 && d <= range) {
      const cos = d < 1e-6 ? 1 : (dx * Math.sin(p.yaw) + dz * Math.cos(p.yaw)) / d;
      if (cos > p.cos || d < 1.2) {
        let clear = true;
        if (raycast && d > 1.2) {
          if (stats.rays - raysAtStepStart >= budget.raysPerStep) deferred = true;
          else {
            eye.x = p.x; eye.y = p.y + p.eyeHeight; eye.z = p.z;
            target.x = s.x; target.y = s.y + 1.1; target.z = s.z;
            stats.rays++;
            clear = !raycast(eye, target);
          }
        }
        if (clear && !deferred) sight = Math.min(1, sightRate(cfgFor(p.profile), cos, d, light, EYE, 0) / 1.2);
      }
    }
    if (hearing > 0 && s.occlude && raycast && !sight && d > 2) {
      // Muffled through walls: reuse the sight ray when there was one; otherwise one more budgeted ray.
      if (stats.rays - raysAtStepStart < budget.raysPerStep) {
        eye.x = p.x; eye.y = p.y + p.eyeHeight; eye.z = p.z;
        target.x = s.x; target.y = s.y + 0.4; target.z = s.z;
        stats.rays++;
        if (raycast(eye, target)) hearing *= PERCEPTION_DEFAULTS.occludedHearing;
      }
    }
    const strength = Math.max(hearing, sight) * s.salience;
    if (strength < p.profile.threshold) return deferred ? -1 : 0;
    const sense = sight >= hearing ? 'sight' : 'hearing';
    const handle = s.key ?? s.id;
    const last = p.noticed.get(handle);
    remember(p, s, strength, sense, d);
    if (last !== undefined && (s.key == null || clock - last < p.profile.repeat)) return strength;
    p.noticed.set(handle, clock);
    stats.notices++;
    const event = { perceiver: p, stimulus: s, strength, sense, distance: d };
    for (const listener of listeners) listener(event);
    return strength;
  }

  let raysAtStepStart = 0;
  function visit(p) {
    stats.visits++;
    let retry = false;
    for (let i = 0; i < stimuli.length; i++) {
      const s = stimuli[i];
      if (s.id <= p.seen && s.key == null) continue;   // one-shot stimuli are tested once per perceiver
      if (test(p, s) === -1) retry = true;
    }
    if (!retry && stimuli.length) p.seen = stimuli[stimuli.length - 1].id;
    else if (retry) stats.deferred++;
    // Forget stale notice handles so the map stays small.
    if (p.noticed.size > 16) for (const [k, t] of p.noticed) if (clock - t > p.profile.repeat * 2) p.noticed.delete(k);
  }

  function step(dt) {
    if (!(dt >= 0)) throw new RangeError('dt must be nonnegative');
    clock += dt;
    stats.steps++;
    for (let i = stimuli.length - 1; i >= 0; i--) {
      if (stimuli[i].expires > clock) continue;
      if (stimuli[i].key != null) byKey.delete(stimuli[i].key);
      stimuli.splice(i, 1);
    }
    raysAtStepStart = stats.rays;
    if (!order.length || !stimuli.length) return;
    const n = Math.min(order.length, budget.perceiversPerStep);
    for (let k = 0; k < n; k++) {
      if (cursor >= order.length) cursor = 0;
      const p = order[cursor++];
      if (p.enabled) visit(p);
    }
  }

  return {
    capabilities: Object.freeze({ sight: true, hearing: true, timeSliced: true, witnesses: true }),
    get quality() { return tier; },
    setQuality(next) { if (!TIERS.includes(next)) throw new RangeError(`Unknown quality: ${next}`); tier = next; budget = BUDGETS[tier]; },
    /** Light 0..1 (night is darker, slower to see) and visibility 0..1 (fog and heavy rain shorten every sight range). */
    setEnvironment({ light: l = light, visibility: v = visibility } = {}) { light = Math.min(1, Math.max(0, l)); visibility = Math.min(1, Math.max(0.15, v)); },
    get time() { return clock; },
    addPerceiver, removePerceiver, move, emit, step,
    get: id => perceivers.get(id) ?? null,
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    /** Perceivers within radius of (x, z), appended to out. */
    query: (x, z, radius, out = [], accept = null) => hash.query(x, z, radius, out, accept),
    nearest: (x, z, radius, accept = null) => hash.nearest(x, z, radius, accept),
    /**
     * Witnesses: perceivers near (x, z) whose memory holds a record matching filter(record) newer than `within` s.
     * This is what a police report reads, so pedestrians, officers and animals share one notion of "who saw it".
     */
    witnesses(x, z, radius, { within = 10, kind = null, out = [] } = {}) {
      return hash.query(x, z, radius, out, p => {
        for (let i = p.memory.length - 1; i >= 0; i--) {
          const r = p.memory[i];
          if (clock - r.at > within) break;
          if (!kind || r.kind === kind) return true;
        }
        return false;
      });
    },
    /** The most threatening memory record of a perceiver newer than `within` s (or null). */
    recall(id, within = 10) {
      const p = perceivers.get(id);
      if (!p) return null;
      let best = null;
      for (const r of p.memory) if (clock - r.at <= within && (!best || r.threat * r.strength > best.threat * best.strength)) best = r;
      return best;
    },
    forget(id) { const p = perceivers.get(id); if (p) { p.memory.length = 0; p.noticed.clear(); p.seen = seq; } },
    get stimuli() { return stimuli; },
    stats: () => ({ ...stats, perceivers: perceivers.size, live: stimuli.length, tier }),
    dispose() { perceivers.clear(); order.length = 0; hash.clear(); stimuli.length = 0; byKey.clear(); listeners.clear(); },
  };
}
