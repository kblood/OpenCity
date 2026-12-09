// Bird flocks: cheap city birds (pigeons on plazas and sidewalks, gulls over docks and water). Engine-free: the host
// steps it with dt and draws what it reads (a renderer such as extensions/fauna-view draws every bird of a species in
// one instanced draw).
//
// The core fauna system (core.js) simulates one animal at a time with fear and trust; that is the right model for a
// cat or a dog, and too much for sixty pigeons. Here a flock shares its decisions (where to circle, where to land) and
// each bird only keeps its own position, a small routine and its wing and head pose.
//
//   ground   forage in the flock's area: idle, walk (head-bob), peck; hurry aside from a walker who comes too close
//   flush    a threat inside the flight-initiation distance, a car close by at speed, a gunshot or explosion within
//            earshot: the bird takes off, and its flockmates follow within a fraction of a second (closest first)
//   flee     climb away from the threat; over roofs when the way is built up (the host's floor(x, z) height field)
//   circle   wheel over open ground at cruise height until the area is quiet, then
//   land     approach, glide down, flare with a few braking beats, fold the wings, forage again
// Gulls also perch (points with a height: container tops, crane beams, posts) and soar: long glides on a wide circle,
// a few slow beats, then back to a free perch.
//
// Flight-initiation distances follow urban field studies: feral pigeons let a walker come to about 1.5-3 m and fly at
// once from a runner (Møller 2008, Blumstein 2006); gulls are bolder on high perches and flush from 4-8 m on the ground.
//
// Read per bird (birds, or forEach): x, y, z, yaw (faces (sin yaw, cos yaw)), pitch, bank, and the pose a renderer
// needs: wing (flap angle, rad, + up), fold (0 spread .. 1 folded), head (pitch, rad, + down) and headFwd (m), plus
// mode ('ground' | 'air' | 'perch'), act and scale.
import { createRng, subSeed } from './rng.js';

const TAU = Math.PI * 2;
const LOUD = new Set(['gunshot', 'explosion', 'crash']);
const G = 9.81;
const wrap = a => { a %= TAU; return a > Math.PI ? a - TAU : a < -Math.PI ? a + TAU : a; };
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const freezeDeep = o => { for (const v of Object.values(o)) if (v && typeof v === 'object') freezeDeep(v); return Object.freeze(o); };

/** Per species: body length (m) for the renderer's scale, speeds (m/s), flight-initiation distance (fid: metres at rest
 * plus metres per m/s of the person's speed), car and noise reactions, wing-beat rates (Hz), cruise height above the
 * ground (m), circle radius (m), how long it stays up (s), and gull perching. */
export const BIRD_SPECIES = freezeDeep({
  pigeon: {
    length: 0.32, walk: 0.32, hurry: 0.9, fly: 8, climb: 3.2, turn: 2.6, fid: [1.2, 1.3], aside: 2.4,
    car: { radius: 3.5, perSpeed: 0.22, minSpeed: 3 }, noise: { gunshot: 70, explosion: 150, horn: 18, crash: 45 },
    beat: 7.5, takeoffBeat: 10, cruise: [4, 9], circle: [7, 13], air: [7, 16], maxAir: 40, flapGlide: [0.9, 0.7],
    scale: [0.92, 1.08], peck: 0.45, perch: null,
  },
  gull: {
    length: 0.6, walk: 0.45, hurry: 1.2, fly: 9.5, climb: 2.8, turn: 1.5, fid: [2.5, 1.0], aside: 4,
    car: { radius: 4, perSpeed: 0.2, minSpeed: 4 }, noise: { gunshot: 90, explosion: 180, horn: 12, crash: 50 },
    beat: 2.8, takeoffBeat: 4.2, cruise: [8, 18], circle: [12, 24], air: [14, 40], maxAir: 80, flapGlide: [1.4, 4.5],
    scale: [0.9, 1.1], peck: 0.15, perch: { time: [8, 30], fid: [2.5, 0.8], highSafe: 2.5 },
  },
});

/** Live birds per quality tier (pigeons + gulls); a host spreads them over flocks round the player. */
export const BIRD_BUDGETS = freezeDeep({ minimal: 20, low: 30, mid: 44, high: 60 });

/**
 * createBirdFlocks({ seed, ground, floor, emit, species })
 *   ground(x, z)  ground height (default 0)
 *   floor(x, z)   the top of whatever stands there (ground, roof, container, tree crown); birds fly over it (default ground)
 *   emit(type, detail)  'fauna:flush' { flock, species, position, cause }, 'fauna:land' { flock, species }
 */
export function createBirdFlocks({ seed = 1, ground = () => 0, floor = null, emit = () => {}, species = null } = {}) {
  const SPECIES = { ...BIRD_SPECIES, ...(species ?? {}) };
  const top = floor ?? ground;
  const flocks = new Map();
  const birds = [];
  let time = 0, nextFlock = 1, nextBird = 1, people = [], cars = [], disposed = false;
  const noises = [];
  const live = () => { if (disposed) throw new Error('Bird flocks are disposed'); };

  // ---------------------------------------------------------------------------------------------------- areas
  function areaOf(area) {
    if (!area) return null;
    if (area.min && area.max) {
      const [x0, z0] = area.min, [x1, z1] = area.max;
      return { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, radius: Math.hypot(x1 - x0, z1 - z0) / 2,
        sample: rng => [x0 + (x1 - x0) * rng.next(), z0 + (z1 - z0) * rng.next()],
        contains: (x, z) => x >= x0 && x <= x1 && z >= z0 && z <= z1,
        clamp: (x, z) => [clamp(x, x0, x1), clamp(z, z0, z1)] };
    }
    const [cx, cz] = area.center, r = area.radius;
    return { cx, cz, radius: r,
      sample: rng => { const a = rng.next() * TAU, d = r * Math.sqrt(rng.next()); return [cx + Math.cos(a) * d, cz + Math.sin(a) * d]; },
      contains: (x, z) => Math.hypot(x - cx, z - cz) <= r,
      clamp: (x, z) => { const d = Math.hypot(x - cx, z - cz); return d <= r ? [x, z] : [cx + (x - cx) * r / d, cz + (z - cz) * r / d]; } };
  }

  /**
   * addFlock({ species, count, area, perches, key }) -> flock id
   *   area     where the flock forages: { min: [x, z], max: [x, z] } or { center: [x, z], radius }
   *   perches  gulls: [[x, y, z], ...] (each holds one bird); a gull flock without an area lives on perches and in the air
   */
  function addFlock({ species: kind = 'pigeon', count = 6, area = null, perches = null, key = null } = {}) {
    live();
    const spec = SPECIES[kind];
    if (!spec) throw new Error(`Unknown bird species: ${kind}`);
    if (!area && !perches?.length) throw new Error('A flock needs an area or perches');
    const id = nextFlock++;
    const rng = createRng(subSeed(seed, `flock/${key ?? id}`));
    const zone = areaOf(area);
    const flock = { id, key, species: kind, spec, rng, zone, perches: (perches ?? []).map(p => ({ x: p[0], y: p[1], z: p[2], bird: null })),
      members: [], circle: null, airSince: -Infinity, airWant: 0, landing: null, lastThreat: -Infinity, threatAt: null };
    flocks.set(id, flock);
    for (let i = 0; i < count; i++) {
      const b = makeBird(flock, i);
      flock.members.push(b); birds.push(b);
    }
    return id;
  }

  function makeBird(flock, index) {
    const { spec, zone } = flock;
    const rng = createRng(subSeed(seed, `bird/${flock.key ?? flock.id}/${index}`));
    const b = { id: nextBird++, flock: flock.id, species: flock.species, spec, rng, index,
      x: 0, y: 0, z: 0, yaw: rng.next() * TAU, pitch: 0, bank: 0, vx: 0, vy: 0, vz: 0, speed: 0,
      mode: 'ground', act: 'idle', timer: rng.range(0.3, 3), target: null, alarmAt: Infinity, phase: rng.next(), beatOn: true,
      beatTimer: 0, wing: 0, fold: 1, head: 0, headFwd: 0, scale: rng.range(spec.scale[0], spec.scale[1]), perch: null,
      circleOffset: rng.range(-0.25, 0.25), heightOffset: rng.range(-1, 1), landSpot: null, hop: 0 };
    const free = flock.perches.filter(p => !p.bird);
    if (spec.perch && free.length && (!zone || rng.next() < 0.6)) {
      const p = free[Math.floor(rng.next() * free.length)];
      sit(b, p);
    } else if (zone) {
      const [x, z] = zone.sample(rng);
      b.x = x; b.z = z; b.y = ground(x, z);
    } else {
      // no free perch and no ground: start in the air round the first perch
      const p = flock.perches[0];
      b.x = p.x; b.z = p.z; b.y = p.y + spec.cruise[0]; b.mode = 'air'; b.act = 'circle'; b.fold = 0; b.speed = spec.fly * 0.7;
    }
    return b;
  }

  function sit(b, p) {
    p.bird = b.id; b.perch = p; b.mode = 'perch'; b.act = 'idle';
    b.x = p.x; b.y = p.y; b.z = p.z; b.fold = 1; b.wing = 0; b.speed = 0; b.vx = b.vy = b.vz = 0; b.pitch = 0; b.bank = 0;
    b.timer = b.rng.range(b.spec.perch.time[0], b.spec.perch.time[1]);
  }

  function removeFlock(id) {
    const flock = flocks.get(id);
    if (!flock) return false;
    flocks.delete(id);
    for (let i = birds.length - 1; i >= 0; i--) if (birds[i].flock === id) birds.splice(i, 1);
    return true;
  }

  // ---------------------------------------------------------------------------------------------------- inputs
  /** People nearby (the player and walkers): [{ position: [x, y, z], velocity: [vx, vy, vz] }]. */
  function setPeople(list) {
    people = (list ?? []).map(p => ({ x: p.position[0], z: p.position[2], vx: p.velocity?.[0] ?? 0, vz: p.velocity?.[2] ?? 0 }));
  }
  /** Moving vehicles nearby: [{ position, velocity }]. */
  function setVehicles(list) {
    cars = (list ?? []).map(v => ({ x: v.position[0], z: v.position[2], vx: v.velocity?.[0] ?? 0, vz: v.velocity?.[2] ?? 0 }));
  }
  /** A noise: kind gunshot | explosion | horn | crash (each species flushes within its own earshot for that kind). */
  function noise({ position, kind = 'gunshot' }) {
    live();
    noises.push({ x: position[0], z: position[2], kind });
  }

  // ---------------------------------------------------------------------------------------------------- flushing
  function flush(flock, first, from, cause) {
    const wasUp = flock.circle !== null;
    flock.lastThreat = time; flock.threatAt = from; flock.landing = null;
    if (!wasUp) {
      flock.airSince = time;
      flock.airWant = flock.rng.range(flock.spec.air[0], flock.spec.air[1]);
      flock.circle = pickCircle(flock, from);
      flock.landing = null;
      emit('fauna:flush', { flock: flock.id, species: flock.species, position: [first.x, first.y, first.z], cause });
    }
    for (const b of flock.members) {
      if (b.mode === 'air') {
        if (b.act === 'land' || b.act === 'approach') { b.act = 'flee'; b.landSpot = null; b.target = fleeTarget(flock, b, from); }
        continue;
      }
      if (b.mode === 'perch' && cause === 'person' && b !== first && b.y - ground(b.x, b.z) > (b.spec.perch?.highSafe ?? 99)) continue;
      const d = Math.hypot(b.x - first.x, b.z - first.z);
      // a bang startles every bird that hears it at once (a few tenths of a second apart); anything else spreads
      // through the flock from the first bird up, the nearest first
      const delay = b === first ? 0 : LOUD.has(cause) ? 0.03 + b.rng.next() * 0.3 : 0.06 + d * 0.045 + b.rng.next() * 0.22;
      b.alarmAt = Math.min(b.alarmAt, time + delay);
      b.threat = from;
    }
  }

  function takeOff(b) {
    const flock = flocks.get(b.flock);
    if (b.perch) { b.perch.bird = null; b.perch = null; }
    b.mode = 'air'; b.act = 'flee'; b.alarmAt = Infinity; b.beatOn = true; b.beatTimer = 0.8 + b.rng.next() * 0.4;
    const from = b.threat ?? [b.x - Math.sin(b.yaw), b.z - Math.cos(b.yaw)];
    const away = Math.atan2(b.x - from[0], b.z - from[1]) + b.rng.range(-0.7, 0.7);
    b.yaw = away;
    b.speed = b.spec.fly * 0.35;
    b.vx = Math.sin(away) * b.speed; b.vz = Math.cos(away) * b.speed; b.vy = b.spec.climb * 0.9;
    b.target = fleeTarget(flock, b, from);
  }

  // The way out: away from the threat, round to open air, at cruise height over whatever stands below.
  function fleeTarget(flock, b, from) {
    const c = flock.circle;
    const away = Math.atan2(b.x - from[0], b.z - from[1]);
    const r = b.rng.range(10, 18);
    // head for the circle's far side from the threat when it is close; otherwise straight away
    const tx = c ? c.x + Math.sin(away) * c.r * 0.6 : b.x + Math.sin(away) * r;
    const tz = c ? c.z + Math.cos(away) * c.r * 0.6 : b.z + Math.cos(away) * r;
    return [tx, (c?.y ?? ground(tx, tz) + b.spec.cruise[0]) + b.heightOffset, tz];
  }

  // Where to wheel: over the flock's own area if it is open to the sky at cruise height, else over the roofs.
  function pickCircle(flock, from) {
    const { spec, rng } = flock;
    const home = flock.zone ? [flock.zone.cx, flock.zone.cz] : [flock.perches[0].x, flock.perches[0].z];
    const base = ground(home[0], home[1]);
    let alt = base + rng.range(spec.cruise[0], spec.cruise[1]);
    // shift the centre a little away from the threat
    const away = from ? Math.atan2(home[0] - from[0], home[1] - from[1]) : rng.next() * TAU;
    const shift = rng.range(2, 6);
    const cx = home[0] + Math.sin(away) * shift, cz = home[1] + Math.cos(away) * shift;
    for (let r = spec.circle[1]; r >= 3.5; r -= 1.5) {
      let high = -Infinity;
      for (let k = 0; k < 12; k++) high = Math.max(high, top(cx + Math.cos(k / 12 * TAU) * r, cz + Math.sin(k / 12 * TAU) * r));
      high = Math.max(high, top(cx, cz));
      if (high < alt - 1.5) return { x: cx, z: cz, y: alt, r: Math.max(r, spec.circle[0] * 0.5), dir: rng.next() < 0.5 ? 1 : -1 };
    }
    // built up all round: wheel over the roofs
    let high = -Infinity;
    for (let k = 0; k < 12; k++) high = Math.max(high, top(cx + Math.cos(k / 12 * TAU) * spec.circle[0], cz + Math.sin(k / 12 * TAU) * spec.circle[0]));
    alt = Math.max(alt, high + 3);
    return { x: cx, z: cz, y: alt, r: spec.circle[0], dir: rng.next() < 0.5 ? 1 : -1 };
  }

  // Threats to one bird on the ground or a perch: people inside the flight-initiation distance, cars passing close at
  // speed. Returns { level: 'flush' | 'aside' | null, from }.
  function threatTo(b) {
    const s = b.spec;
    const high = b.mode === 'perch' ? b.y - ground(b.x, b.z) : 0;
    const fid = b.mode === 'perch' && s.perch ? s.perch.fid : s.fid;
    let best = null, level = null;
    for (const p of people) {
      const dx = b.x - p.x, dz = b.z - p.z, d = Math.hypot(dx, dz);
      if (d > 14) continue;
      const speed = Math.hypot(p.vx, p.vz);
      const closing = d > 0.01 ? (p.vx * dx + p.vz * dz) / d : speed; // + toward the bird
      const pace = closing > 0 ? speed : speed * 0.4;
      const reach = fid[0] + fid[1] * pace + (high > 0 ? -Math.min(high, 6) * 0.6 : 0);
      if (high > (s.perch?.highSafe ?? 99) && speed < 3) continue;
      if (d < reach && (pace > 2.6 || d < fid[0] * 0.75)) return { level: 'flush', from: [p.x, p.z], cause: 'person' };
      if (d < Math.max(reach, s.aside) && high <= 0) { level = 'aside'; best = [p.x, p.z]; }
    }
    for (const c of cars) {
      const speed = Math.hypot(c.vx, c.vz);
      if (speed < s.car.minSpeed) continue;
      const d = Math.hypot(b.x - c.x, b.z - c.z);
      if (d < s.car.radius + s.car.perSpeed * speed && high < 3) return { level: 'flush', from: [c.x, c.z], cause: 'vehicle' };
    }
    return { level, from: best };
  }

  // ---------------------------------------------------------------------------------------------------- the step
  function step(dt) {
    live();
    if (!(dt > 0)) return;
    // slice long frames so the flight never overshoots a landing
    const n = Math.ceil(dt / 0.05), h = dt / n;
    for (let i = 0; i < n; i++) substep(h);
  }

  function substep(dt) {
    time += dt;
    for (const sound of noises.splice(0)) {
      for (const flock of flocks.values()) {
        const reach = flock.spec.noise[sound.kind] ?? 0;
        let first = null, best = Infinity;
        for (const b of flock.members) {
          const d = Math.hypot(b.x - sound.x, b.z - sound.z);
          if (d < reach && d < best) { best = d; first = b; }
        }
        if (first) flush(flock, first, [sound.x, sound.z], sound.kind);
      }
    }
    for (const flock of flocks.values()) {
      // perception: one look per bird on the ground; the first that is scared enough flushes the flock
      for (const b of flock.members) {
        if (b.mode === 'air' || b.alarmAt < Infinity) continue;
        const t = threatTo(b);
        if (t.level === 'flush') { b.threat = t.from; flush(flock, b, t.from, t.cause); break; }
        if (t.level === 'aside' && b.mode === 'ground' && b.act !== 'hurry') {
          const away = Math.atan2(b.x - t.from[0], b.z - t.from[1]) + b.rng.range(-0.5, 0.5);
          const r = b.spec.aside * b.rng.range(0.6, 1);
          let tx = b.x + Math.sin(away) * r, tz = b.z + Math.cos(away) * r;
          if (flock.zone) [tx, tz] = flock.zone.clamp(tx, tz);
          b.act = 'hurry'; b.target = [tx, tz]; b.timer = 3;
        }
        if (flock.circle) flock.lastThreat = Math.max(flock.lastThreat, t.level ? time : -Infinity);
      }
      // ready to come down? the area has been quiet for a while and the birds have been up long enough
      if (flock.circle && !flock.landing) {
        const up = time - flock.airSince, quiet = time - flock.lastThreat;
        if ((up > flock.airWant && quiet > 4 && areaQuiet(flock)) || up > flock.spec.maxAir) chooseLanding(flock);
      }
      for (const b of flock.members) {
        if (b.alarmAt <= time && b.mode !== 'air') takeOff(b);
        if (b.mode === 'air') fly(flock, b, dt);
        else if (b.mode === 'perch') perched(flock, b, dt);
        else forage(flock, b, dt);
      }
      if (flock.circle && flock.members.every(b => b.mode !== 'air')) {
        flock.circle = null; flock.landing = null;
        emit('fauna:land', { flock: flock.id, species: flock.species });
      }
    }
  }

  function areaQuiet(flock) {
    const z = flock.zone;
    if (!z) return true;
    for (const p of people) {
      const d = Math.hypot(p.x - z.cx, p.z - z.cz) - z.radius;
      if (d < 2 && Math.hypot(p.vx, p.vz) > 2.6) return false;
    }
    return true;
  }

  // Each bird gets a landing spot: on the area, the side away from people standing in it; gulls prefer free perches.
  function chooseLanding(flock) {
    flock.landing = { at: time, taken: new Set() };
    for (const b of flock.members) if (b.mode === 'air' && b.act !== 'flee') assignSpot(flock, b);
  }
  function assignSpot(flock, b) {
    const taken = flock.landing.taken;
    {
      let spot = null;
      const free = flock.perches.filter(p => !p.bird && !taken.has(p));
      if (flock.spec.perch && free.length && (!flock.zone || b.rng.next() < 0.65)) {
        const p = free[Math.floor(b.rng.next() * free.length)];
        taken.add(p); spot = { x: p.x, y: p.y, z: p.z, perch: p };
      } else if (flock.zone) {
        let bestScore = -Infinity;
        for (let k = 0; k < 6; k++) {
          const [x, z] = flock.zone.sample(b.rng);
          let near = Infinity;
          for (const p of people) near = Math.min(near, Math.hypot(p.x - x, p.z - z));
          const score = Math.min(near, 12) + b.rng.next();
          if (score > bestScore) { bestScore = score; spot = { x, y: ground(x, z), z }; }
        }
      } else return;
      b.landSpot = spot;
      b.act = 'approach';
    }
  }

  // ---------------------------------------------------------------------------------------------------- flight
  function fly(flock, b, dt) {
    const s = b.spec;
    let tx, ty, tz, want = s.fly;
    if (b.act === 'flee') {
      [tx, ty, tz] = b.target;
      if (Math.hypot(tx - b.x, tz - b.z) < 3) b.act = 'circle';
    }
    if (b.act === 'circle' && flock.landing && !b.landSpot) assignSpot(flock, b);
    if (b.act === 'circle') {
      const c = flock.circle ?? (flock.circle = pickCircle(flock, null));
      const r = c.r * (1 + b.circleOffset * 0.6);
      const ang = Math.atan2(b.z - c.z, b.x - c.x) + c.dir * (0.55 + b.circleOffset * 0.3);
      tx = c.x + Math.cos(ang) * r; tz = c.z + Math.sin(ang) * r; ty = c.y + b.heightOffset;
      want = s.fly * 0.85;
    }
    if (b.act === 'approach' || b.act === 'land') {
      const spot = b.landSpot;
      if (!spot || spot.perch && spot.perch.bird && spot.perch.bird !== b.id) { b.act = 'circle'; b.landSpot = null; return fly(flock, b, dt); }
      const dh = Math.hypot(spot.x - b.x, spot.z - b.z);
      if (b.act === 'approach') {
        // come in on a glide slope of about 1 in 2.5, starting from the circle height
        tx = spot.x; tz = spot.z; ty = spot.y + Math.max(0.6, dh / 2.5);
        want = clamp(dh * 0.9, 2.2, s.fly);
        if (dh < 4 && b.y - spot.y < 2.4) b.act = 'land';
      } else {
        tx = spot.x; tz = spot.z; ty = spot.y; want = clamp(dh * 1.4, 0.6, 3);
        if (dh < 0.35 && b.y - spot.y < 0.12) { touchDown(flock, b, spot); return; }
      }
    }
    // keep over whatever stands ahead (roofs, containers, trees)
    const hy = Math.atan2(tx - b.x, tz - b.z);
    const look = Math.max(2, b.speed * 1.2);
    const ahead = Math.max(top(b.x + Math.sin(b.yaw) * look, b.z + Math.cos(b.yaw) * look), top(b.x, b.z));
    if (b.act !== 'land') ty = Math.max(ty, ahead + 1.6);
    // steer: yaw toward the target at the turn rate, speed toward want, climb or sink toward ty
    const turn = s.turn * (b.act === 'land' ? 2.2 : 1) * dt;
    const dyaw = clamp(wrap(hy - b.yaw), -turn, turn);
    b.yaw = wrap(b.yaw + dyaw);
    const yawRate = dyaw / dt;
    b.speed += clamp(want - b.speed, -6 * dt, 5 * dt);
    const climb = clamp((ty - b.y) * 1.4, -s.climb * 1.1, s.climb * (b.act === 'flee' ? 1.4 : 1));
    b.vy += clamp(climb - b.vy, -8 * dt, 8 * dt);
    b.vx = Math.sin(b.yaw) * b.speed; b.vz = Math.cos(b.yaw) * b.speed;
    b.x += b.vx * dt; b.z += b.vz * dt; b.y += b.vy * dt;
    const floorHere = top(b.x, b.z);
    if (b.act !== 'land' && b.y < floorHere + 0.4) { b.y = floorHere + 0.4; b.vy = Math.max(b.vy, 0); }
    // attitude: bank into the turn, pitch with the climb (nose up while landing)
    const bankWant = clamp(Math.atan2(b.speed * yawRate, G), -0.9, 0.9);
    b.bank += (bankWant - b.bank) * Math.min(1, dt * 6);
    const pitchWant = b.act === 'land' ? -0.55 : -Math.atan2(b.vy, Math.max(1, b.speed)) * 0.8;
    b.pitch += (pitchWant - b.pitch) * Math.min(1, dt * 5);
    // wings: spread; beat while climbing, slow or landing, glide otherwise (pigeons: a few beats then a glide)
    b.fold = Math.max(0, b.fold - dt * 7);
    b.headFwd *= 0.9; b.head += (0 - b.head) * Math.min(1, dt * 8);
    const needPower = b.vy > 0.6 || b.speed < s.fly * 0.55 || b.act === 'land' || b.act === 'flee' && time - flock.airSince < 1.2;
    b.beatTimer -= dt;
    if (b.beatTimer <= 0) {
      b.beatOn = !b.beatOn;
      b.beatTimer = b.beatOn ? s.flapGlide[0] * b.rng.range(0.7, 1.3) : s.flapGlide[1] * b.rng.range(0.6, 1.4);
    }
    const flapping = needPower || b.beatOn;
    const rate = b.act === 'land' || time - flock.airSince < 1 ? s.takeoffBeat : s.beat;
    if (flapping) {
      b.phase = (b.phase + rate * dt) % 1;
      b.wing = 0.15 + 0.85 * Math.sin(b.phase * TAU) * (b.act === 'land' ? 1 : 0.85);
    } else {
      // glide with a slight dihedral; finish the beat smoothly
      b.wing += (0.22 - b.wing) * Math.min(1, dt * 6);
    }
  }

  function touchDown(flock, b, spot) {
    b.x = spot.x; b.z = spot.z; b.y = spot.y; b.vx = b.vy = b.vz = 0; b.speed = 0; b.pitch = 0; b.bank = 0;
    b.landSpot = null; b.threat = null;
    if (spot.perch) { sit(b, spot.perch); return; }
    b.mode = 'ground'; b.act = 'idle'; b.timer = b.rng.range(0.4, 1.5);
  }

  // ---------------------------------------------------------------------------------------------------- ground
  function forage(flock, b, dt) {
    const s = b.spec;
    b.fold = Math.min(1, b.fold + dt * 5);
    b.wing += (0 - b.wing) * Math.min(1, dt * 10);
    b.pitch *= 0.8; b.bank *= 0.8;
    b.timer -= dt;
    if (b.act === 'walk' || b.act === 'hurry') {
      const [tx, tz] = b.target;
      const dx = tx - b.x, dz = tz - b.z, d = Math.hypot(dx, dz);
      const speed = b.act === 'hurry' ? s.hurry : s.walk;
      if (d < 0.08 || b.timer < -6) { b.act = 'idle'; b.timer = b.rng.range(0.4, 2); }
      else {
        const want = Math.atan2(dx, dz);
        b.yaw = wrap(b.yaw + clamp(wrap(want - b.yaw), -8 * dt, 8 * dt));
        const v = Math.min(speed, d / dt);
        b.x += Math.sin(b.yaw) * v * dt; b.z += Math.cos(b.yaw) * v * dt; b.speed = v;
        // the head-bob: thrust forward, then hold still while the body catches up (about 2 bobs per stride, 0.06 m)
        b.phase = (b.phase + v / (s.length * 0.22) * dt) % 1;
        const p = b.phase;
        b.headFwd = s.length * 0.08 * (p < 0.3 ? p / 0.3 : 1 - (p - 0.3) / 0.7) - s.length * 0.03;
        b.head += (0.05 - b.head) * Math.min(1, dt * 10);
      }
    } else if (b.act === 'peck') {
      b.speed = 0;
      // quick jabs at the ground: down fast, up a little slower
      b.phase = (b.phase + 3.2 * dt) % 1;
      const p = b.phase;
      b.head = p < 0.35 ? 1.05 * Math.sin(p / 0.35 * Math.PI * 0.5) : 1.05 * Math.cos((p - 0.35) / 0.65 * Math.PI * 0.5);
      b.headFwd = s.length * 0.06 * b.head;
      if (b.timer <= 0) { b.act = 'idle'; b.timer = b.rng.range(0.5, 2.5); }
    } else {
      b.speed = 0;
      b.headFwd *= 0.85;
      // look about: small head tilts
      b.head += (Math.sin(time * 1.7 + b.index) * 0.12 - b.head) * Math.min(1, dt * 4);
      if (b.timer <= 0) {
        const r = b.rng.next();
        if (r < s.peck) { b.act = 'peck'; b.timer = b.rng.range(0.8, 2.6); b.phase = 0; }
        else if (flock.zone && r < s.peck + 0.4) {
          // stroll: a short walk, mostly forward, staying in the area and off the others
          const ang = b.yaw + b.rng.range(-1.3, 1.3), d = b.rng.range(0.3, 1.4) * (s.length / 0.32);
          let [tx, tz] = [b.x + Math.sin(ang) * d, b.z + Math.cos(ang) * d];
          if (!flock.zone.contains(tx, tz)) [tx, tz] = flock.zone.sample(b.rng);
          b.act = 'walk'; b.target = [tx, tz]; b.timer = 4;
        } else { b.act = 'idle'; b.timer = b.rng.range(0.6, 3); b.yaw = wrap(b.yaw + b.rng.range(-0.8, 0.8)); }
      }
    }
    // personal space: a nudge off flockmates closer than a body length
    for (const o of flock.members) {
      if (o === b || o.mode !== 'ground') continue;
      const dx = b.x - o.x, dz = b.z - o.z, d = Math.hypot(dx, dz), min = s.length * 0.9;
      if (d > 0.001 && d < min) { const k = (min - d) * 0.5; b.x += dx / d * k; b.z += dz / d * k; }
    }
    b.y = ground(b.x, b.z);
  }

  function perched(flock, b, dt) {
    b.fold = Math.min(1, b.fold + dt * 5);
    b.wing += (0 - b.wing) * Math.min(1, dt * 10);
    b.headFwd *= 0.85;
    b.head += (Math.sin(time * 0.9 + b.index * 1.7) * 0.15 - b.head) * Math.min(1, dt * 3);
    b.timer -= dt;
    // a gull takes a turn in the air now and then; the flock's circle carries it until it lands again
    if (b.timer <= 0) {
      b.timer = b.rng.range(b.spec.perch.time[0], b.spec.perch.time[1]);
      if (b.rng.next() < 0.5) {
        if (!flock.circle) {
          flock.circle = pickCircle(flock, null); flock.airSince = time; flock.landing = null; flock.lastThreat = -Infinity;
          flock.airWant = flock.rng.range(flock.spec.air[0], flock.spec.air[1]);
        }
        b.threat = [b.x - Math.sin(b.yaw) * 2, b.z - Math.cos(b.yaw) * 2];
        b.alarmAt = time;
      } else b.yaw = wrap(b.yaw + b.rng.range(-1.2, 1.2));
    }
  }

  return {
    addFlock, removeFlock, setPeople, setVehicles, noise, step,
    get time() { return time; },
    /** Every bird (read only). */
    get birds() { return birds; },
    get count() { return birds.length; },
    flock: id => flocks.get(id) ?? null,
    get flocks() { return [...flocks.values()]; },
    /** Flock summary for tests and HUDs. */
    state(id) {
      const f = flocks.get(id);
      if (!f) return null;
      const by = mode => f.members.filter(b => b.mode === mode).length;
      return { id, species: f.species, ground: by('ground'), air: by('air'), perch: by('perch'), circling: Boolean(f.circle),
        center: centerOf(f) };
    },
    dispose() { disposed = true; flocks.clear(); birds.length = 0; noises.length = 0; },
  };

  function centerOf(f) {
    let x = 0, z = 0;
    for (const b of f.members) { x += b.x; z += b.z; }
    const n = f.members.length || 1;
    return [x / n, z / n];
  }
}
