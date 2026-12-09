// Fauna core: an engine-agnostic simulation of real-world animals in a game world. No three.js, no DOM, no timers;
// the host calls step(dt) and draws what it reads.
//
// Each animal has a species (species.js), per-individual traits (boldness, curiosity), and three live values: fear,
// trust (tameable species only) and a curiosity drive. It perceives the player (pace, closing speed, directness,
// crouch, noise), vehicles and noises (gunshots, explosions, horns), and picks a state:
//   rest / wander      routine inside its zone (idle, sit, lie; walk to a sampled point)
//   curious            a tameable animal walks up to a still or crouched player and waits within reach
//   alert              stops and watches the threat
//   backoff            retreats from the threat at a walk, warns (hiss, bark) when crowded
//   flee               bolts away (birds fly); a pen keeps farm animals inside; ends in `hide` once calm and far
//   hide               rests, wary, until fear has settled
//   pet / eat          after a successful context action
//   follow             a fed dog follows the player for a while; `leashed` dogs walk beside their owner
//   hurt               knocked down by a hit (car, bullet, melee), then flees limping; never killed here
// A `perch` (spawn option: a raised spot such as a wall top or a doorstep, { y, radius }) holds a calm animal: it rests
// there instead of wandering, jumps down when it bolts or walks off, and hops back up once it has calmed down.
// Outputs per animal: position, heading, speed, gait (idle|sit|lie|eat|walk|run|fly) and playback rate, the body-
// language cue and expression (temperament.js), the last vocal cue, and the interaction state.
//
// Determinism: each animal draws from its own seeded stream, so the same seed and inputs give the same world whatever
// else spawns. Far animals (beyond the tier's simRadius from the focus) step every fourth call with the accumulated dt.
import { clamp, finite, positive, SYSTEM_TIERS } from '../host/system.js';
import { createRng, subSeed } from './rng.js';
import { FAUNA_BUDGETS, FAUNA_CLASSES, FAUNA_SPECIES } from './species.js';
import { bodyLanguage, comfortRadius, FEAR, INTERACT_FEAR, interactionHint, noiseStartle, personThreat, rollTemperament, stepFear, stepTrust, vehicleThreat } from './temperament.js';
import { toZone } from './zones.js';

export const FAUNA_SCHEMA = 'gamesystems.fauna.v1';
const TAU = Math.PI * 2;
const MAX_SLICE = 0.1;
// A walk clip played up to 2.2x reads as a brisk walk / trot cadence; beyond it the run clip takes over. Composer legs
// sweep less ground per cycle than a real limb, so a dog keeping pace with a strolling owner walks at a quick cadence.
const WALK_TO_RUN = 2.2;
const NOISE_RADIUS = Object.freeze({ gunshot: 60, explosion: 120, horn: 25, shout: 15, crash: 40 });
const wrap = a => { a %= TAU; return a > Math.PI ? a - TAU : a < -Math.PI ? a + TAU : a; };
/** Heading h faces (sin h, cos h) on the ground: three.js rotation.y = h for a model that faces +Z. */
const headingTo = (dx, dz) => Math.atan2(dx, dz);

export function createFaunaSystem({
  seed = 1, quality = 'high', emit = () => {}, ground = null, blocked = null,
  species = null, budgets = null, memory = null, maxRate = 2.5, focusFromPlayer = true,
} = {}) {
  if (!SYSTEM_TIERS.includes(quality)) throw new RangeError(`Unknown quality: ${quality}`);
  if (typeof emit !== 'function') throw new TypeError('emit must be a function');
  positive(maxRate, 'maxRate');
  const SPECIES = { ...FAUNA_SPECIES, ...(species ?? {}) };
  const BUDGETS = budgets ? Object.fromEntries(SYSTEM_TIERS.map(t => [t, { ...FAUNA_BUDGETS[t], ...(budgets[t] ?? {}) }])) : FAUNA_BUDGETS;
  let tier = quality, time = 0, frame = 0, nextId = 1, disposed = false, emitter = emit;
  const agents = new Map(), zones = new Map(), noises = [];
  const remembered = new Map(Object.entries(memory ?? {}));
  let player = null, vehicles = [], focus = null;

  const send = (type, detail) => emitter(type, detail);
  const live = () => { if (disposed) throw new Error('Fauna system is disposed'); };

  function addZone(z) { live(); const zone = toZone(z); if (zones.has(zone.id)) throw new Error(`Duplicate zone id: ${zone.id}`); zones.set(zone.id, zone); return zone; }
  const zoneOf = z => z == null ? null : typeof z === 'string' ? (zones.get(z) ?? (() => { throw new Error(`Unknown zone: ${z}`); })()) : toZone(z);

  function spawn({ species: kind, position, heading, zone = null, key = null, id = null, seed: s = null, leash = null, clipSpeeds = null, traits = null, stray = false, perch = null } = {}) {
    live();
    const spec = SPECIES[kind];
    if (!spec) throw new Error(`Unknown fauna species: ${String(kind)}`);
    if (!Array.isArray(position) || position.length !== 3 || !position.every(Number.isFinite)) throw new TypeError('position needs [x, y, z]');
    const agentId = id ?? `${kind}-${nextId++}`;
    if (agents.has(agentId)) throw new Error(`Duplicate fauna id: ${agentId}`);
    if (leash && (typeof leash.anchor !== 'function' || !(leash.length > 0))) throw new TypeError('leash needs anchor() and a positive length');
    if (perch && !Number.isFinite(perch.y)) throw new TypeError('perch needs a height y');
    const rng = createRng(s ?? subSeed(seed, `${agentId}:${key ?? ''}`));
    const t = { ...rollTemperament(rng, spec), ...(traits ?? {}) };
    const mem = key != null && spec.remembers ? remembered.get(key) : null;
    const clip = { walk: clipSpeeds?.walk ?? spec.speeds.walk, run: clipSpeeds?.run ?? spec.speeds.run };
    const a = {
      id: agentId, species: kind, spec, class: spec.class, key, stray, rng, zone: zoneOf(zone),
      home: [position[0], position[2]], x: position[0], y: position[1], z: position[2],
      heading: heading ?? (rng.next() * TAU - Math.PI), speed: 0, vx: 0, vz: 0,
      boldness: clamp(t.boldness, 0, 1), curiosity: clamp(t.curiosity, 0, 1),
      fear: 0, trust: spec.tameable ? clamp(mem?.trust ?? 0, 0, 1) : 0, fed: mem?.fed ?? 0, petted: mem?.petted ?? 0,
      state: 'rest', pose: 'idle', timer: rng.range(1, 6), target: null, threatFrom: null, faceTo: null,
      gait: 'idle', rate: 1, clip, cue: 'relaxed', expression: null, vocal: null, vocalCooldown: 0,
      leash: leash ? { anchor: leash.anchor, length: leash.length, last: null, ovx: 0, ovz: 0 } : null,
      follow: null, limp: 0, altitude: 0, flying: false, acc: 0, slot: nextId % 4, remembered: !!mem,
      perch: perch ? { x: position[0], z: position[2], y: perch.y, radius: perch.radius ?? 0.45, on: true } : null, lift: 0,
    };
    if (a.perch) { const gy = ground ? ground(a.x, a.z) : position[1]; a.lift = Math.max(0, perch.y - (Number.isFinite(gy) ? gy : position[1])); a.y = perch.y; }
    Object.assign(a, bodyLanguage(spec, a));
    agents.set(agentId, a);
    send('fauna:spawn', { id: agentId, species: kind, position: [a.x, a.y, a.z], remembered: a.remembered });
    return a;
  }

  function remove(id) { const a = agents.get(id); if (!a) return false; remember(a); agents.delete(id); send('fauna:despawn', { id }); return true; }
  function remember(a) {
    if (!a.key || !a.spec.remembers || !a.spec.tameable) return;
    if (a.trust > 0.01 || a.fed || a.petted) remembered.set(a.key, { trust: Math.round(a.trust * 1000) / 1000, fed: a.fed, petted: a.petted });
  }

  function setPlayer(p) {
    if (p == null) { player = null; return; }
    const pos = p.position;
    if (!Array.isArray(pos) || pos.length !== 3 || !pos.every(Number.isFinite)) throw new TypeError('player.position needs [x, y, z]');
    const v = p.velocity ?? [0, 0, 0];
    player = { x: pos[0], y: pos[1], z: pos[2], vx: finite(v[0], 'velocity'), vz: finite(v[2], 'velocity'), crouched: !!p.crouched, noise: clamp(p.noise ?? 0, 0, 1), hasFood: !!p.food };
    if (focusFromPlayer) focus = [player.x, player.z];
  }
  function setVehicles(list) {
    vehicles = (list ?? []).map(v => ({ x: v.position[0], z: v.position[2], vx: v.velocity?.[0] ?? 0, vz: v.velocity?.[2] ?? 0 }));
  }
  function noise({ position, kind = 'gunshot', radius = null }) {
    live();
    noises.push({ x: position[0], z: position[2], kind, radius: radius ?? NOISE_RADIUS[kind] ?? 20 });
  }
  function setFocus(p) { focus = p ? [p[0], p[2]] : null; }

  // ---------------------------------------------------------------- perception and decisions
  function say(a, cue) {
    if (a.vocalCooldown > 0 || !cue || cue === 'none') return;
    a.vocal = { cue, sound: a.spec[cue] ?? cue, time };
    a.vocalCooldown = cue === 'calm' ? 4 : 2.5;
    send('fauna:vocal', { id: a.id, species: a.species, cue, sound: a.spec[cue] ?? cue, position: [a.x, a.y, a.z] });
  }

  function perceive(a, dt) {
    const s = a.spec;
    let threat = 0, best = 0, from = null, d = Infinity, pSpeed = 0, calm = 1;
    const R = comfortRadius(s, a.trust, a.boldness);
    if (player) {
      const dx = a.x - player.x, dz = a.z - player.z;
      d = Math.hypot(dx, dz);
      pSpeed = Math.hypot(player.vx, player.vz);
      const closing = d > 1e-6 ? (player.vx * dx + player.vz * dz) / d : 0;
      const pt = a.follow || a.leash ? 0 : personThreat({ d, speed: pSpeed, closing, crouched: player.crouched, noise: player.noise, R, awareness: s.awareness, trust: a.trust });
      threat += pt; if (pt > best) { best = pt; from = [player.x, player.z]; }
      calm = player.crouched && pSpeed < 1.2 ? 1.5 : d > s.awareness || pSpeed < 0.25 ? 1 : 0;
    }
    for (const v of vehicles) {
      const dx = a.x - v.x, dz = a.z - v.z, dv = Math.hypot(dx, dz), sp = Math.hypot(v.vx, v.vz);
      const vt = vehicleThreat({ d: dv, speed: sp, closing: dv > 1e-6 ? (v.vx * dx + v.vz * dz) / dv : 0, carRadius: s.carRadius });
      threat += vt; if (vt > best) { best = vt; from = [v.x, v.z]; }
      if (vt > 0) calm = 0;
    }
    a.fear = stepFear(a.fear, threat, dt, { boldness: a.boldness, calm });
    if (s.tameable) a.trust = stepTrust(a.trust, dt, { near: d < 2 * R, calm: calm > 0, fear: a.fear });
    if (from && best > 0.05) a.threatFrom = from;
    return { d, pSpeed, R, threat };
  }

  function decide(a, dt, sense) {
    const s = a.spec, prev = a.state;
    a.timer -= dt;
    if (a.limp > 0) a.limp -= dt;
    const fromDist = a.threatFrom ? Math.hypot(a.x - a.threatFrom[0], a.z - a.threatFrom[1]) : Infinity;
    if (a.state === 'hurt') { if (a.timer <= 0) { a.state = 'flee'; a.limp = 20; a.target = null; } }
    else if (a.leash) leashed(a, sense);
    else if (a.fear >= FEAR.bolt || (a.state === 'flee' && !(a.fear < FEAR.calm && fromDist >= s.fleeDistance))) {
      if (a.state !== 'flee') { a.state = 'flee'; a.target = null; say(a, 'warn'); send('fauna:flee', { id: a.id, species: a.species, from: a.threatFrom }); }
    } else if (a.state === 'flee') { a.state = 'hide'; a.timer = a.rng.range(3, 7); a.pose = s.rest.sit ? 'sit' : 'idle'; a.flying = a.flying && a.altitude > 0; }
    else if ((a.state === 'pet' || a.state === 'eat' || a.state === 'hide') && a.timer > 0 && a.fear < FEAR.backoff) { /* keep */ }
    else if (a.fear >= FEAR.backoff) {
      if (a.state !== 'backoff') { a.state = 'backoff'; a.target = null; }
      if (sense.d < sense.R * 0.6 || (a.fear > 0.62 && sense.d < sense.R)) say(a, 'warn');
    } else if (a.fear >= FEAR.alert) { a.state = 'alert'; a.target = null; }
    else if (a.follow && time < a.follow.until) a.state = 'follow';
    else if (curious(a, sense)) a.state = 'curious';
    else if (a.state !== 'wander' && a.state !== 'rest') { a.state = 'rest'; a.timer = a.rng.range(2, 6); a.pose = 'idle'; a.target = null; }
    if (a.follow && time >= a.follow.until) { a.follow = null; send('fauna:follow', { id: a.id, following: false, reason: 'timeout' }); }
    if (a.state === 'rest' && a.timer <= 0) {
      // on its perch a calm animal stays put (a new rest pose); off it, wandering leads back up
      if (a.perch?.on) { a.pose = restPose(a); a.timer = a.rng.range(6, 20); }
      else { a.state = 'wander'; a.target = pickTarget(a); }
    }
    if (a.state === 'wander' && !a.target) a.target = pickTarget(a);
    if (prev !== a.state) send('fauna:state', { id: a.id, from: prev, to: a.state });
  }

  function curious(a, { d, pSpeed }) {
    const s = a.spec;
    if (!s.tameable || !player || a.fear >= 0.2 || d > 9) return false;
    if (!(pSpeed < 0.3 || player.crouched)) return a.state === 'curious' && pSpeed < 0.8 && d < 3;
    return a.curiosity * (0.4 + a.trust) + (player.crouched ? 0.15 : 0) + (player.hasFood ? 0.15 : 0) > 0.35;
  }

  function leashed(a, sense) {
    a.state = a.fear >= FEAR.backoff ? 'cower' : 'leashed';
    if (a.state === 'cower' && sense.d < sense.R) say(a, 'warn');
  }

  function pickTarget(a) {
    const s = a.spec;
    if (a.perch && !a.perch.on) return [a.perch.x, a.perch.z];
    for (let k = 0; k < 8; k++) {
      let p;
      if (a.zone) p = a.zone.sample(a.rng);
      else { const r = s.wanderRadius * Math.sqrt(a.rng.next()), ang = a.rng.next() * TAU; p = [a.home[0] + r * Math.cos(ang), a.home[1] + r * Math.sin(ang)]; }
      if (Math.hypot(p[0] - a.x, p[1] - a.z) > 0.6) return p;
    }
    return null;
  }

  function restPose(a) {
    const w = a.spec.rest, total = (w.idle ?? 0) + (w.sit ?? 0) + (w.lie ?? 0);
    let r = a.rng.next() * total;
    for (const pose of ['idle', 'sit', 'lie']) { r -= w[pose] ?? 0; if (r < 0) return pose; }
    return 'idle';
  }

  // ---------------------------------------------------------------- locomotion
  function move(a, dt, sense) {
    const s = a.spec;
    let want = 0, dir = null, face = null;
    const walk = a.clip.walk * (0.92 + 0.16 * ((a.slot % 4) / 3));
    const away = () => { const f = a.threatFrom ?? [player?.x ?? a.x - 1, player?.z ?? a.z]; return headingTo(a.x - f[0], a.z - f[1]); };
    switch (a.state) {
      case 'flee': {
        if (s.flies) { a.flying = true; if (!a.target) { const h = away() + a.rng.range(-0.6, 0.6), r = s.fleeDistance * a.rng.range(1, 1.6); a.target = [a.x + Math.sin(h) * r, a.z + Math.cos(h) * r]; } }
        dir = s.flies && a.target ? headingTo(a.target[0] - a.x, a.target[1] - a.z) : away();
        want = (s.flies ? s.speeds.fly : s.speeds.run) * (a.limp > 0 ? 0.55 : 1);
        if (s.flies && a.target && Math.hypot(a.target[0] - a.x, a.target[1] - a.z) < 1) want = 0;
        break;
      }
      case 'backoff': dir = away(); want = walk * 1.15; break;
      case 'alert': case 'cower': face = a.threatFrom ? headingTo(a.threatFrom[0] - a.x, a.threatFrom[1] - a.z) : null; break;
      case 'curious': {
        const stop = Math.max(0.55, s.reach * 0.75);
        face = headingTo(player.x - a.x, player.z - a.z);
        if (sense.d > stop + 0.1) { dir = face; want = walk * clamp((sense.d - stop) / 0.6, 0.45, 1); }
        break;
      }
      case 'follow': {
        const ph = Math.hypot(player.vx, player.vz) > 0.3 ? Math.atan2(player.vx, player.vz) : a.heading;
        const tx = player.x - Math.sin(ph) * 1.6 + Math.cos(ph) * 0.7, tz = player.z - Math.cos(ph) * 1.6 - Math.sin(ph) * 0.7;
        const dt2 = Math.hypot(tx - a.x, tz - a.z), pSpeed = Math.hypot(player.vx, player.vz);
        if (dt2 > 0.5) { dir = headingTo(tx - a.x, tz - a.z); want = dt2 > 6 ? s.speeds.run : Math.max(walk, Math.min(s.speeds.run, pSpeed * 1.1 + (dt2 - 0.5) * 0.4)); }
        else face = headingTo(player.x - a.x, player.z - a.z);
        break;
      }
      case 'leashed': break;
      case 'wander': {
        if (a.target) {
          const dx = a.target[0] - a.x, dz = a.target[1] - a.z, dd = Math.hypot(dx, dz);
          if (dd < 0.3) { a.target = null; a.state = 'rest'; a.pose = restPose(a); a.timer = a.pose === 'lie' ? a.rng.range(10, 30) : a.rng.range(3, 12); }
          else { dir = headingTo(dx, dz); want = walk * clamp(dd / 0.8, 0.5, 1); }
        }
        break;
      }
      default: break;
    }
    if (a.leash) ({ dir, want, face } = leashMove(a, dt, walk));

    // accelerate toward the wanted speed, turn toward the wanted heading
    const accel = a.state === 'flee' || a.state === 'hurt' ? 14 : 3;
    a.speed += clamp(want - a.speed, -accel * 1.5 * dt, accel * dt);
    if (a.speed < 0.01 && want === 0) a.speed = 0;
    const goal = dir ?? face;
    if (goal != null) {
      const turn = s.turnRate * (a.state === 'flee' ? 1.6 : dir == null ? 0.6 : 1) * dt;
      a.heading = wrap(a.heading + clamp(wrap(goal - a.heading), -turn, turn));
    }
    if (a.state === 'hurt') a.speed = 0;
    let nx = a.x + Math.sin(a.heading) * a.speed * dt, nz = a.z + Math.cos(a.heading) * a.speed * dt;
    if (blocked && a.speed > 0 && !a.flying && blocked(a.x, a.z, nx, nz)) {
      let ok = false;
      for (const off of [0.6, -0.6, 1.2, -1.2, 2, -2]) {
        const h = a.heading + off, tx = a.x + Math.sin(h) * a.speed * dt, tz = a.z + Math.cos(h) * a.speed * dt;
        if (!blocked(a.x, a.z, tx, tz)) { a.heading = wrap(h); nx = tx; nz = tz; ok = true; break; }
      }
      if (!ok) { nx = a.x; nz = a.z; a.speed = 0; a.target = a.state === 'wander' ? pickTarget(a) : a.target; }
    }
    if (a.zone && (a.zone.bounded || (a.state === 'wander' || a.state === 'rest')) && !a.zone.contains(nx, nz) && a.zone.contains(a.x, a.z)) {
      [nx, nz] = a.zone.clamp(nx, nz);
      if (a.state === 'wander') a.target = pickTarget(a);
    }
    if (a.leash) [nx, nz] = leashClamp(a, nx, nz);
    a.vx = (nx - a.x) / dt; a.vz = (nz - a.z) / dt; a.x = nx; a.z = nz;
    // birds: climb while fleeing, glide down near the landing point
    if (a.flying) {
      const left = a.target ? Math.hypot(a.target[0] - a.x, a.target[1] - a.z) : 0;
      const cruise = 3 + 5 * ((a.slot % 4) / 3);
      a.altitude = left > 6 && a.state === 'flee' ? Math.min(cruise, a.altitude + 3 * dt) : Math.max(0, a.altitude - 2.2 * dt);
      if (a.altitude <= 0 && (left < 1.5 || a.state !== 'flee')) { a.flying = false; a.altitude = 0; a.target = null; if (a.state === 'flee' && a.fear < FEAR.calm) { a.state = 'hide'; a.timer = a.rng.range(2, 5); } }
    }
    const gy = ground ? ground(a.x, a.z) : a.y - a.altitude - a.lift;
    const base = Number.isFinite(gy) ? gy : a.y - a.altitude - a.lift;
    if (a.perch) {
      const P = a.perch, off = Math.hypot(a.x - P.x, a.z - P.z);
      if (P.on && off > P.radius) P.on = false; // jumped down (bolted, or walked up to the player)
      else if (!P.on && off < Math.min(0.3, P.radius) && (a.state === 'rest' || a.state === 'wander' || a.state === 'hide')) {
        P.on = true; a.speed = 0; a.target = null; a.state = 'rest'; a.pose = restPose(a); a.timer = a.rng.range(6, 20);
      }
      const want = P.on ? Math.max(0, P.y - base) : 0;
      a.lift += clamp(want - a.lift, -5 * dt, 4 * dt); // a hop up, a drop down (about a quarter second for a garden wall)
    }
    a.y = base + a.altitude + a.lift;
  }

  function leashMove(a, dt, walk) {
    const o = a.leash.anchor();
    const L = a.leash;
    if (L.last) { L.ovx = (o[0] - L.last[0]) / dt; L.ovz = (o[2] - L.last[2]) / dt; }
    L.last = [o[0], o[1], o[2]];
    const oSpeed = Math.hypot(L.ovx, L.ovz), oh = oSpeed > 0.2 ? Math.atan2(L.ovx, L.ovz) : a.heading;
    let tx, tz;
    if (a.state === 'cower') { tx = o[0] - Math.sin(oh) * 0.6; tz = o[2] - Math.cos(oh) * 0.6; }
    else if (oSpeed > 0.2) { tx = o[0] + Math.sin(oh) * 0.5 + Math.cos(oh) * 0.55; tz = o[2] + Math.cos(oh) * 0.5 - Math.sin(oh) * 0.55; }
    else {
      // owner stands: sniff around within the leash
      if (!a.target || Math.hypot(a.target[0] - o[0], a.target[1] - o[2]) > L.length * 0.9 || a.timer <= 0) {
        const r = L.length * 0.7 * Math.sqrt(a.rng.next()), ang = a.rng.next() * TAU; a.target = [o[0] + r * Math.cos(ang), o[2] + r * Math.sin(ang)]; a.timer = a.rng.range(3, 8);
      }
      [tx, tz] = a.target;
    }
    const dd = Math.hypot(tx - a.x, tz - a.z);
    if (dd < 0.25) return { dir: null, want: 0, face: oSpeed > 0.2 ? oh : null };
    const want = Math.max(oSpeed > 0.2 ? oSpeed * (dd > 1 ? 1.25 : 1) : walk * 0.8, walk * 0.5);
    return { dir: headingTo(tx - a.x, tz - a.z), want: Math.min(want, a.spec.speeds.run), face: null };
  }
  function leashClamp(a, x, z) {
    const o = a.leash.last; if (!o) return [x, z];
    const dx = x - o[0], dz = z - o[2], d = Math.hypot(dx, dz), L = a.leash.length;
    return d <= L ? [x, z] : [o[0] + dx * L / d, o[2] + dz * L / d];
  }

  function present(a) {
    const s = a.spec;
    let gait = 'idle', rate = 1;
    if (a.flying) gait = 'fly';
    else if (a.speed < 0.04) gait = a.state === 'hurt' ? 'lie' : a.state === 'eat' ? 'eat' : a.state === 'rest' || a.state === 'hide' ? a.pose : 'idle';
    else if (a.speed <= a.clip.walk * WALK_TO_RUN) { gait = 'walk'; rate = a.speed / a.clip.walk; }
    else { gait = 'run'; rate = a.speed / a.clip.run; }
    a.gait = gait; a.rate = clamp(rate, 0.4, maxRate);
    const bl = bodyLanguage(s, a);
    a.cue = bl.cue; a.expression = bl.expression;
  }

  // ---------------------------------------------------------------- step
  function step(dt) {
    live();
    finite(dt, 'dt');
    if (dt <= 0) return;
    // noises reach every animal at once, whatever its update slice
    for (const n of noises.splice(0)) {
      for (const a of agents.values()) {
        const d = Math.hypot(a.x - n.x, a.z - n.z), k = noiseStartle({ d, radius: n.radius, kind: n.kind }) * (1.2 - 0.6 * a.boldness) * (a.follow || a.leash ? 0.6 : 1);
        if (k > 0) { a.fear = clamp(a.fear + k, 0, 1); a.threatFrom = [n.x, n.z]; }
      }
    }
    frame++;
    const budget = BUDGETS[tier];
    for (const a of agents.values()) {
      a.acc += dt;
      const far = focus && Math.hypot(a.x - focus[0], a.z - focus[1]) > budget.simRadius;
      if (far && (frame + a.slot) % 4 !== 0 && a.state !== 'flee') continue;
      let left = a.acc; a.acc = 0;
      while (left > 1e-9) {
        const h = Math.min(MAX_SLICE, left); left -= h;
        a.vocalCooldown = Math.max(0, a.vocalCooldown - h);
        const sense = perceive(a, h);
        decide(a, h, sense);
        move(a, h, sense);
      }
      present(a);
    }
    time += dt;
  }

  // ---------------------------------------------------------------- interaction
  function readiness(a, action, distance) {
    const s = a.spec;
    if (!s.tameable) return { ready: false, reason: 'wild' };
    if (a.state === 'flee' || a.state === 'hurt' || a.state === 'hide') return { ready: false, reason: 'scared' };
    if (distance > s.reach + (action === 'feed' ? 0.9 : 0.3)) return { ready: false, reason: 'far' };
    if (a.fear >= INTERACT_FEAR[action]) return { ready: false, reason: 'scared' };
    return { ready: true, reason: null };
  }

  /** The animal a context key would act on near `position`: tameable ones within maxDistance, else the nearest wild one. */
  function interactable(position, { maxDistance = 3, food = player?.hasFood ?? false } = {}) {
    live();
    let best = null, bestD = Infinity, wild = null, wildD = Infinity;
    for (const a of agents.values()) {
      const d = Math.hypot(a.x - position[0], a.z - position[2]);
      if (a.spec.tameable) { if (d <= maxDistance && d < bestD) { best = a; bestD = d; } }
      else if (d < Math.min(a.spec.comfort[0] * 1.5, 12) && d < wildD) { wild = a; wildD = d; }
    }
    const a = best ?? wild; if (!a) return null;
    const d = best ? bestD : wildD;
    const action = !a.spec.tameable ? null : food && a.fed < 3 && !a.follow ? 'feed' : 'pet';
    const { ready } = action ? readiness(a, action, d) : { ready: false };
    const pSpeed = player ? Math.hypot(player.vx, player.vz) : 0;
    const hint = interactionHint({ spec: a.spec, fear: a.fear, distance: d, playerSpeed: pSpeed, crouched: !!player?.crouched, state: a.state, food, ready, action });
    return { id: a.id, species: a.species, action, ready, distance: d, hint, cue: a.cue, fear: a.fear, trust: a.trust };
  }

  /** Performs a context action ('pet' | 'feed') on an animal. Returns { ok, reason }. */
  function interact(id, action, { position = player ? [player.x, player.y, player.z] : null } = {}) {
    live();
    const a = agents.get(id);
    if (!a) throw new Error(`Unknown fauna id: ${id}`);
    if (action !== 'pet' && action !== 'feed') throw new RangeError(`Unknown fauna action: ${action}`);
    if (!position) throw new TypeError('interact needs a position (or setPlayer first)');
    const d = Math.hypot(a.x - position[0], a.z - position[2]);
    const { ready, reason } = readiness(a, action, d);
    if (!ready) {
      if (reason === 'scared' && a.spec.tameable && a.state !== 'flee' && a.state !== 'hurt') {
        a.fear = clamp(a.fear + 0.35, 0, 1); a.threatFrom = [position[0], position[2]]; a.vocalCooldown = 0; say(a, 'warn');
      }
      send(`fauna:${action}`, { id, ok: false, reason });
      return { ok: false, reason };
    }
    const face = headingTo(position[0] - a.x, position[2] - a.z);
    a.heading = face; a.speed = 0; a.target = null;
    if (action === 'pet') {
      a.trust = clamp(a.trust + 0.18 * (1 - a.trust) * (0.7 + 0.6 * a.boldness), 0, 1);
      a.fear = Math.max(0, a.fear - 0.25); a.petted++;
      a.state = 'pet'; a.timer = 2.5; a.vocalCooldown = 0; say(a, 'calm');
    } else {
      a.trust = clamp(a.trust + 0.3 * (1 - a.trust), 0, 1);
      a.fear = Math.max(0, a.fear - 0.3); a.fed++;
      a.state = 'eat'; a.timer = 5; a.vocalCooldown = 0; say(a, 'greet');
      if (a.spec.follows && a.trust >= 0.3 && !a.leash) { a.follow = { until: time + 240 }; send('fauna:follow', { id, following: true }); }
    }
    remember(a);
    send(`fauna:${action}`, { id, ok: true, trust: a.trust, species: a.species });
    return { ok: true, reason: null };
  }

  function dismiss(id) {
    const a = agents.get(id); if (!a?.follow) return false;
    a.follow = null; send('fauna:follow', { id, following: false, reason: 'dismissed' }); return true;
  }

  /** A hit (vehicle, bullet, melee): knocked down, a hurt cry, then a limping flight. Never removes the animal.
   * `harm: false` (a host that keeps animals unharmed, e.g. for shots) makes it a near miss instead: no knock-down and
   * no limp; the animal warns and bolts away from the blow (a leashed one cowers behind its owner). */
  function hit(id, { kind = 'car', direction = null, strength = 1, harm = true } = {}) {
    live();
    const a = agents.get(id); if (!a) throw new Error(`Unknown fauna id: ${id}`);
    a.fear = 1; a.trust *= 0.5; a.follow = null; a.vocalCooldown = 0;
    if (!harm) {
      say(a, 'warn');
      if (direction) { const n = Math.hypot(direction[0], direction[2]) || 1; a.threatFrom = [a.x - direction[0] / n * 3, a.z - direction[2] / n * 3]; }
      if (a.leash) a.state = 'cower';
      else { a.state = 'flee'; a.target = null; }
      remember(a);
      send('fauna:hit', { id, kind, species: a.species, position: [a.x, a.y, a.z], harm: false });
      return;
    }
    say(a, 'hurt');
    if (a.spec.flies) { a.state = 'flee'; a.target = null; }
    else {
      a.state = 'hurt'; a.timer = 1.2 + 1.5 * clamp(strength, 0, 2) / 2; a.speed = 0; a.target = null;
      if (direction) {
        const n = Math.hypot(direction[0], direction[2]) || 1, push = Math.min(1.5, 0.8 * strength);
        a.x += direction[0] / n * push; a.z += direction[2] / n * push;
        a.threatFrom = [a.x - direction[0] / n * 3, a.z - direction[2] / n * 3];
      }
    }
    remember(a);
    send('fauna:hit', { id, kind, species: a.species, position: [a.x, a.y, a.z] });
  }

  // ---------------------------------------------------------------- tiers and population
  function setQuality(value) { if (!SYSTEM_TIERS.includes(value)) throw new RangeError(`Unknown quality: ${value}`); tier = value; }
  /** Animals over the tier budget, farthest from the focus first (the host despawns them). */
  function excess() {
    const out = [], b = BUDGETS[tier];
    for (const cls of FAUNA_CLASSES) {
      const list = [...agents.values()].filter(a => a.class === cls && !a.follow);
      if (list.length <= b[cls]) continue;
      const dist = a => focus ? Math.hypot(a.x - focus[0], a.z - focus[1]) : 0;
      list.sort((p, q) => dist(q) - dist(p));
      out.push(...list.slice(0, list.length - b[cls]).map(a => a.id));
    }
    for (const a of agents.values()) if (focus && !a.follow && Math.hypot(a.x - focus[0], a.z - focus[1]) > b.cullRadius && !out.includes(a.id)) out.push(a.id);
    return out;
  }

  return {
    schema: FAUNA_SCHEMA,
    get quality() { return tier; },
    get budget() { return BUDGETS[tier]; },
    get time() { return time; },
    get agents() { return [...agents.values()]; },
    get zones() { return [...zones.values()]; },
    agent: id => agents.get(id) ?? null,
    count: cls => cls ? [...agents.values()].filter(a => a.class === cls).length : agents.size,
    addZone, spawn, remove, setPlayer, setVehicles, noise, setFocus, step,
    interactable, interact, dismiss, hit, setQuality, excess,
    memory() { for (const a of agents.values()) remember(a); return Object.fromEntries(remembered); },
    setEmitter(fn) { if (typeof fn !== 'function') throw new TypeError('emit must be a function'); emitter = fn; },
    dispose() { disposed = true; agents.clear(); zones.clear(); noises.length = 0; },
  };
}
