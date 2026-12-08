// Water core: an engine-agnostic water world. No three.js, no DOM, no timers; the host calls step(dt).
//
// It owns the water bodies (shape, still level, bed, kind, density, exposure, current), the shared Gerstner wave set and
// its wind-driven amplitudes, rain for the surface, and a ring of short-lived disturbances (wakes, splashes, impact
// rings) for the renderer. Every query is a pure function of the world state and an explicit time, so physics at a fixed
// step, replays and a server agree with what the renderer draws.
//
// Surface queries (t defaults to the world clock):
//   getSurfaceHeight(x, z, t)        world y of the moving surface; NaN where there is no water body
//   getSurfaceNormal(x, z, t, out)   unit normal [x, y, z]
//   sampleSurface(xz, t, out)        batched: for each (x, z) pair writes [height, nx, ny, nz]; returns the wet count
//   getDepth(x, z)                   still-water depth to the bed (0 on dry land or outside every body)
//   getBedHeight(x, z)               bed world y (NaN outside every body)
//   getFlow(x, z, out)               current velocity [vx, vz] in m/s
//   bodyAt(x, z)                     { id, kind, style, density, level, exposure } or null
//   murk(x, z)                       extra turbidity (0..1) of a sheltered basin at a point (the renderer greens it)
// Obstacles: solid things standing in the water (quay faces, moles, pillars) as { type: 'segment', a, b } | { type: 'rect',
// min, max } | { type: 'circle', center, radius }. The renderer draws a foam lip along them; nothing else reads them yet.
//   isUnderwater([x, y, z], t)       below the moving surface and above the bed
//   immersion([x, y, z], t)          metres below the moving surface (negative above it; NaN outside water)
// Weather in: setWind(vx, vz) / setRain(intensity), or bindWeather(weather) to read `wind` and `rainIntensity` each step.
// Tiers: setQuality(tier) changes the render budgets only. The displaced surface is the same on every tier.
import { clamp, finite, positive, SYSTEM_TIERS, tierState } from '../host/system.js';
import { createBed, createShape } from './bathymetry.js';
import { createRng, subSeed } from './rng.js';
import { createWaveSet, displaceAt, invertAt, MAX_WAVES, normalAt, seaStateTargets, TAU, wavePhases } from './waves.js';
import { createBuoyancy } from './buoyancy.js';

export const WATER_SCHEMA = 'gamesystems.water.v1';
export const WATER_KINDS = Object.freeze(['sea', 'river', 'lake', 'pool']);
export const WATER_DENSITY = Object.freeze({ fresh: 1000, salt: 1025 });
const MAX_STEP = 3600;

/** Render and effect budgets per tier. The simulation never reads them. */
export const WATER_BUDGETS = Object.freeze({
  minimal: Object.freeze({ detailNormals: 0, foam: 0, ripples: 0, reflections: 0, refraction: 0, caustics: 0, splashes: 0, wakes: 0, sparkle: 0 }),
  // low draws the rings of a splash or a wake, not its droplets (they come in from mid, with refraction and ripples)
  low: Object.freeze({ detailNormals: 1, foam: 1, ripples: 0, reflections: 0, refraction: 0, caustics: 0, splashes: 0, wakes: 16, sparkle: 1 }),
  mid: Object.freeze({ detailNormals: 2, foam: 1, ripples: 1, reflections: 1, refraction: 1, caustics: 0, splashes: 128, wakes: 32, sparkle: 1 }),
  high: Object.freeze({ detailNormals: 3, foam: 1, ripples: 1, reflections: 1, refraction: 1, caustics: 1, splashes: 256, wakes: 64, sparkle: 1 }),
});

const DISTURB_LIFE = 3.2;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function normaliseBody(def, index) {
  if (!def || typeof def !== 'object') throw new TypeError('water body must be an object');
  const kind = def.kind ?? 'lake';
  if (!WATER_KINDS.includes(kind)) throw new RangeError(`Unknown water kind: ${kind} (use ${WATER_KINDS.join(', ')})`);
  const level = finite(def.level ?? 0, 'body level');
  const shape = createShape(def.shape);
  const bed = createBed(def.bed, shape, level);
  const density = positive(def.density ?? (kind === 'sea' ? WATER_DENSITY.salt : WATER_DENSITY.fresh), 'body density');
  const exposure = clamp(finite(def.exposure ?? (kind === 'sea' ? 1 : kind === 'pool' ? 0.01 : 0.1), 'body exposure'), 0, 1);
  const shoreDepth = positive(def.shoreDepth ?? 2.5, 'body shoreDepth');
  const shoreFloor = clamp(finite(def.shoreFloor ?? 0.25, 'body shoreFloor'), 0, 1);
  let flow = null;
  if (def.flow) {
    const [vx, vz] = def.flow.velocity ?? [0, 0];
    finite(vx, 'flow velocity x'); finite(vz, 'flow velocity z');
    const speed = Math.hypot(vx, vz);
    flow = { vx, vz, speed, profile: def.flow.profile ?? 'uniform', field: typeof def.flow.field === 'function' ? def.flow.field : null };
    if (flow.profile === 'channel') {
      // Across-stream half width from the shape: distance from the centre line (through the shape centre, along the flow).
      const [x0, z0, x1, z1] = shape.bounds;
      const ux = speed ? vx / speed : 1, uz = speed ? vz / speed : 0;
      flow.ux = ux; flow.uz = uz;
      flow.half = Math.max(0.5, Math.abs(-uz) * (x1 - x0) / 2 + Math.abs(ux) * (z1 - z0) / 2);
    }
  }
  return Object.freeze({
    id: String(def.id ?? `water-${index}`), kind, style: String(def.style ?? kind), level, density, exposure, shoreDepth,
    shoreFloor, shape, bed, flow, priority: Number(def.priority ?? 0), tags: Object.freeze({ ...(def.tags ?? {}) }),
  });
}

function normaliseShelter(def) {
  const shape = createShape(def.shape);
  return Object.freeze({ shape, factor: clamp(finite(def.factor ?? 0.3, 'shelter factor'), 0, 1),
    feather: positive(def.feather ?? 20, 'shelter feather'), murk: clamp(finite(def.murk ?? 0, 'shelter murk'), 0, 1) });
}

/** An obstacle as 2D segments [ax, az, bx, bz, radius]: a wall face, a box's four sides, or a pillar (a point and its radius). */
function obstacleSegments(def) {
  const v = (p, name) => [finite(p?.[0], name + ' x'), finite(p?.[1], name + ' z')];
  if (def?.type === 'segment') { const [ax, az] = v(def.a, 'obstacle a'), [bx, bz] = v(def.b, 'obstacle b'); return [[ax, az, bx, bz, 0]]; }
  if (def?.type === 'circle') { const [x, z] = v(def.center, 'obstacle center'); return [[x, z, x, z, positive(def.radius, 'obstacle radius')]]; }
  if (def?.type === 'rect') {
    const [x0, z0] = v(def.min, 'obstacle min'), [x1, z1] = v(def.max, 'obstacle max');
    return [[x0, z0, x1, z0, 0], [x1, z0, x1, z1, 0], [x1, z1, x0, z1, 0], [x0, z1, x0, z0, 0]];
  }
  throw new RangeError(`Unknown obstacle type: ${def?.type} (use segment, rect or circle)`);
}

export function createWaterWorld({
  seed = 1, quality = 'high', emit = () => {}, bodies = [], shelter = [], waves: waveOptions = {}, responseS = 25,
  rainResponseS = 2, wind = [0, 0], swellAngle = null, clock = 0, obstacles = [],
} = {}) {
  if (typeof emit !== 'function') throw new TypeError('emit must be a function');
  finite(seed, 'seed');
  positive(responseS, 'responseS');
  let emitter = emit;
  const tiers = tierState(quality);
  const waves = createWaveSet({ seed, ...waveOptions });
  const n = waves.length;
  const rng = createRng(subSeed(seed, 'swell'));
  const swell = swellAngle ?? rng.next() * TAU;
  const list = [];
  const byId = new Map();
  const shelters = shelter.map(normaliseShelter);
  const edges = Object.freeze(obstacles.flatMap(obstacleSegments).map(e => Object.freeze(e)));
  let time = finite(clock, 'clock');
  let windX = finite(wind[0] ?? 0, 'wind x'), windZ = finite(wind[1] ?? 0, 'wind z');
  let rainTarget = 0, rain = 0;
  let weather = null;
  let disposed = false;
  const target = { a: new Float64Array(n), s: new Float64Array(n), hs: 0, peak: 0 };
  seaStateTargets(waves, windX, windZ, { out: target, swellAngle: swell });
  const amp = Float64Array.from(target.a), side = Float64Array.from(target.s);
  const disturbances = [];
  let disturbSeq = 0;
  let buoyancy = null;
  // Scratch (single-threaded; queries never re-enter).
  const phase = new Float64Array(n);
  let phaseTime = NaN;
  const inv = new Float64Array(3), disp = new Float64Array(3), nrm = new Float64Array(3);

  const live = () => { if (disposed) throw new Error('Water world was disposed'); };
  const post = (name, data) => emitter(name, data);
  const phasesAt = t => {
    if (t !== phaseTime) { wavePhases(waves, t, phase); phaseTime = t; }
    return phase;
  };

  function addBody(def) {
    live();
    const body = normaliseBody(def, list.length);
    if (byId.has(body.id)) throw new RangeError(`Duplicate water body id: ${body.id}`);
    list.push(body);
    list.sort((a, b) => b.priority - a.priority);
    byId.set(body.id, body);
    return body.id;
  }
  for (const def of bodies) addBody(def);

  function bodyRecordAt(x, z) {
    for (const body of list) {
      const [x0, z0, x1, z1] = body.shape.bounds;
      if (x < x0 || x > x1 || z < z0 || z > z1) continue;
      if (body.shape.contains(x, z)) return body;
    }
    return null;
  }

  function shelterAt(x, z) {
    let f = 1;
    for (const s of shelters) {
      const [x0, z0, x1, z1] = s.shape.bounds;
      if (x < x0 - s.feather || x > x1 + s.feather || z < z0 - s.feather || z > z1 + s.feather) continue;
      // Fully sheltered `feather` metres inside the zone, unsheltered at its edge.
      f *= 1 - (1 - s.factor) * smooth(0, s.feather, s.shape.inside(x, z));
    }
    return f;
  }

  /** Turbidity a sheltered basin adds at a point (0..1): each zone's murk, full `feather` metres inside it. */
  function murkAt(x, z) {
    let m = 0;
    for (const s of shelters) {
      if (!s.murk) continue;
      const [x0, z0, x1, z1] = s.shape.bounds;
      if (x < x0 - s.feather || x > x1 + s.feather || z < z0 - s.feather || z > z1 + s.feather) continue;
      m = Math.max(m, s.murk * smooth(0, s.feather, s.shape.inside(x, z)));
    }
    return m;
  }

  /** Wave modulation (0..1) at a rest point of a body: exposure x shelter x shoreline attenuation. The renderer uses it per vertex. */
  function modulation(body, x, z) {
    const depth = body.level - body.bed.height(x, z);
    const shore = body.shoreFloor + (1 - body.shoreFloor) * smooth(0, body.shoreDepth, depth);
    return body.exposure * shelterAt(x, z) * shore;
  }

  const modulators = new WeakMap();
  function invert(body, x, z, t) {
    const p = phasesAt(t);
    let m = modulators.get(body);
    if (!m) modulators.set(body, m = (x0, z0) => modulation(body, x0, z0));
    return invertAt(waves, amp, side, p, x, z, m, inv);
  }

  function surfaceOf(body, x, z, t) {
    const [x0, z0, m] = invert(body, x, z, t);
    displaceAt(waves, amp, side, phase, x0, z0, m, disp);
    return body.level + disp[1];
  }

  function getSurfaceHeight(x, z, t = time) {
    const body = bodyRecordAt(x, z);
    return body ? surfaceOf(body, x, z, t) : NaN;
  }

  function getSurfaceNormal(x, z, t = time, out = [0, 1, 0]) {
    const body = bodyRecordAt(x, z);
    if (!body) { out[0] = 0; out[1] = 1; out[2] = 0; return out; }
    const [x0, z0, m] = invert(body, x, z, t);
    normalAt(waves, amp, side, phase, x0, z0, m, out);
    return out;
  }

  function sampleSurface(xz, t = time, out = new Float32Array((xz.length >> 1) * 4)) {
    let wet = 0;
    for (let i = 0, j = 0; i + 1 < xz.length; i += 2, j += 4) {
      const x = xz[i], z = xz[i + 1];
      const body = bodyRecordAt(x, z);
      if (!body) { out[j] = NaN; out[j + 1] = 0; out[j + 2] = 1; out[j + 3] = 0; continue; }
      const [x0, z0, m] = invert(body, x, z, t);
      displaceAt(waves, amp, side, phase, x0, z0, m, disp);
      normalAt(waves, amp, side, phase, x0, z0, m, nrm);
      out[j] = body.level + disp[1]; out[j + 1] = nrm[0]; out[j + 2] = nrm[1]; out[j + 3] = nrm[2];
      wet++;
    }
    return wet;
  }

  function getBedHeight(x, z) {
    const body = bodyRecordAt(x, z);
    return body ? body.bed.height(x, z) : NaN;
  }

  function getDepth(x, z) {
    const body = bodyRecordAt(x, z);
    return body ? Math.max(0, body.level - body.bed.height(x, z)) : 0;
  }

  function getFlow(x, z, out = [0, 0]) {
    out[0] = 0; out[1] = 0;
    const body = bodyRecordAt(x, z);
    const f = body?.flow;
    if (!f) return out;
    if (f.field) { f.field(x, z, out); return out; }
    let scale = 1;
    if (f.profile === 'channel') {
      const [cx, cz] = body.shape.center;
      const across = Math.abs(-(x - cx) * f.uz + (z - cz) * f.ux);
      scale = Math.max(0, 1 - (across / f.half) ** 2) * 1.5;  // parabolic, mean = the given speed
    }
    const shallow = smooth(0, 0.6, body.level - body.bed.height(x, z));
    out[0] = f.vx * scale * shallow; out[1] = f.vz * scale * shallow;
    return out;
  }

  function bodyAt(x, z) {
    const b = bodyRecordAt(x, z);
    return b ? { id: b.id, kind: b.kind, style: b.style, density: b.density, level: b.level, exposure: b.exposure } : null;
  }

  function immersion(point, t = time) {
    const body = bodyRecordAt(point[0], point[2]);
    if (!body) return NaN;
    if (point[1] < body.bed.height(point[0], point[2])) return NaN;   // inside the bed, not the water
    return surfaceOf(body, point[0], point[2], t) - point[1];
  }

  const isUnderwater = (point, t = time) => immersion(point, t) > 0;

  function easeTowards(dt) {
    if (weather) {
      const w = weather.wind;
      if (w) { windX = Number(w[0]) || 0; windZ = Number(w[2]) || 0; }
      rainTarget = clamp(Number(weather.rainIntensity) || 0, 0, 1);
    }
    seaStateTargets(waves, windX, windZ, { out: target, swellAngle: swell });
    const k = 1 - Math.exp(-dt / responseS);
    for (let i = 0; i < n; i++) { amp[i] += (target.a[i] - amp[i]) * k; side[i] += (target.s[i] - side[i]) * k; }
    rain += (rainTarget - rain) * (1 - Math.exp(-dt / rainResponseS));
  }

  function step(dt) {
    live();
    finite(dt, 'dt');
    if (dt < 0) throw new RangeError('dt must be nonnegative');
    let left = Math.min(dt, MAX_STEP);
    while (left > 0) {
      const slice = Math.min(left, 1);
      easeTowards(slice);
      time += slice;
      left -= slice;
    }
    phaseTime = NaN;
    while (disturbances.length && time - disturbances[0].time > disturbances[0].life) disturbances.shift();
  }

  function disturb({ x, z, radius = 1, strength = 1, velocity = [0, 0], life = DISTURB_LIFE, kind = 'ring' } = {}) {
    live();
    finite(x, 'disturb x'); finite(z, 'disturb z');
    const body = bodyRecordAt(x, z);
    if (!body) return null;
    const d = Object.freeze({ id: ++disturbSeq, x, z, radius: positive(radius, 'disturb radius'), strength: clamp(Number(strength) || 0, 0, 4),
      vx: Number(velocity[0]) || 0, vz: Number(velocity[1]) || 0, time, life: positive(life, 'disturb life'), kind, body: body.id,
      level: body.level });
    disturbances.push(d);
    if (disturbances.length > 256) disturbances.shift();
    return d.id;
  }

  /** Uniform data for the renderer: per wave [dir.x, dir.z, k, phase] and [amplitude, horizontal, 0, 0]. */
  function waveUniforms(t = time, outA = new Float32Array(MAX_WAVES * 4), outB = new Float32Array(MAX_WAVES * 4)) {
    const p = phasesAt(t);
    outA.fill(0); outB.fill(0);
    for (let i = 0; i < n; i++) {
      const w = waves[i];
      outA[i * 4] = w.dx; outA[i * 4 + 1] = w.dz; outA[i * 4 + 2] = w.k; outA[i * 4 + 3] = p[i];
      outB[i * 4] = amp[i]; outB[i * 4 + 1] = side[i];
    }
    return { count: n, a: outA, b: outB };
  }

  const api = {
    get time() { return time; },
    get quality() { return tiers.quality; },
    get budgets() { return WATER_BUDGETS[tiers.quality]; },
    get waves() { return waves; },
    get bodies() { return list.slice(); },
    get rain() { return rain; },
    get wind() { return [windX, windZ]; },
    get seaState() { return { hs: target.hs, peak: target.peak, amplitudes: Array.from(amp) }; },
    get disturbances() { return disturbances; },
    /** Obstacle edges as frozen [ax, az, bx, bz, radius] (the renderer's foam lips). */
    get edges() { return edges; },
    murk: (x, z) => murkAt(x, z),
    get buoyancy() { return buoyancy; },
    body: id => byId.get(id) ?? null,
    addBody,
    removeBody(id) {
      const body = byId.get(id);
      if (!body) return false;
      list.splice(list.indexOf(body), 1);
      byId.delete(id);
      return true;
    },
    bodyAt, getSurfaceHeight, getSurfaceNormal, sampleSurface, getBedHeight, getDepth, getFlow, immersion, isUnderwater,
    modulation(x, z, id = null) {
      const body = id ? byId.get(id) : bodyRecordAt(x, z);
      return body ? modulation(body, x, z) : 0;
    },
    /** Displaced position of a rest point (for render meshes and tests): [x, y, z] world. */
    displaced(x0, z0, t = time, out = [0, 0, 0], id = null) {
      const body = id ? byId.get(id) : bodyRecordAt(x0, z0);
      if (!body) { out[0] = x0; out[1] = NaN; out[2] = z0; return out; }
      displaceAt(waves, amp, side, phasesAt(t), x0, z0, modulation(body, x0, z0), disp);
      out[0] = x0 + disp[0]; out[1] = body.level + disp[1]; out[2] = z0 + disp[2];
      return out;
    },
    waveUniforms,
    disturb,
    setWind(vx, vz) {
      if (Array.isArray(vx)) [vx, vz] = vx.length >= 3 ? [vx[0], vx[2]] : vx;
      windX = finite(vx, 'wind x'); windZ = finite(vz, 'wind z');
    },
    setRain(value) { rainTarget = clamp(finite(value, 'rain'), 0, 1); },
    bindWeather(source) { weather = source ?? null; if (weather) easeTowards(0); },
    /** Jumps the sea state to the current wind (no easing): scene setup and tests. */
    settle() {
      if (weather) easeTowards(0);
      seaStateTargets(waves, windX, windZ, { out: target, swellAngle: swell });
      amp.set(target.a); side.set(target.s); rain = rainTarget;
    },
    step,
    setEmitter(fn) { if (typeof fn !== 'function') throw new TypeError('emit must be a function'); emitter = fn; },
    emit: post,
    setQuality(tier) { live(); tiers.setQuality(tier); },
    /** Binds a physics adapter (host contract: pose, velocity, applyForce, applyTorque) and returns the buoyancy helper. */
    attachPhysics(adapter, options) { buoyancy = createBuoyancy(api, adapter, options); return buoyancy; },
    capture() {
      return { schema: WATER_SCHEMA, time, wind: [windX, windZ], rain, rainTarget, amp: Array.from(amp), side: Array.from(side),
        disturbances: disturbances.map(d => ({ ...d })), disturbSeq };
    },
    restore(saved) {
      live();
      if (saved?.schema !== WATER_SCHEMA || saved.amp?.length !== n) throw new TypeError('Invalid water state');
      time = finite(saved.time, 'time'); [windX, windZ] = saved.wind; rain = saved.rain; rainTarget = saved.rainTarget;
      amp.set(saved.amp); side.set(saved.side);
      disturbances.length = 0;
      for (const d of saved.disturbances ?? []) disturbances.push(Object.freeze({ ...d }));
      disturbSeq = saved.disturbSeq ?? disturbances.length;
      phaseTime = NaN;
    },
    dispose() { disposed = true; list.length = 0; byId.clear(); disturbances.length = 0; weather = null; },
    tiers: SYSTEM_TIERS,
  };
  return api;
}
