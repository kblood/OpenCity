// Weather core: an engine-agnostic simulation. No three.js, no DOM, no timers; the host calls step(dt).
//
// It owns a weather state (a preset kind) and blends continuously towards the next one, so every queried channel is
// smooth: cloud cover, rain and snow intensity, fog, wind (mean, gusts, direction), temperature, plus slower surface
// state that integrates over time: wetness, puddles and snow cover. Lightning and thunder are discrete events.
//
// Determinism: the schedule, wind and lightning each draw from their own seeded stream, and a scheduled change fires at
// its exact scheduled time even inside a long step, so the same seed gives the same weather whatever the frame rate.
// The simulation never depends on the quality tier (tiers only change what an adapter draws).
import { clamp, finite, positive, SYSTEM_TIERS, tierState } from '../host/system.js';
import { createRng, subSeed } from './rng.js';
import { CHANNELS, SURFACE_GRIP, WEATHER_BUDGETS, WEATHER_CLIMATE, WEATHER_KINDS, WEATHER_PRESETS, WEATHER_SCHEDULE } from './presets.js';

export const WEATHER_SCHEMA = 'gamesystems.weather.v1';
const MAX_STEP = 3600;       // one step() call may span at most an hour; it is sliced internally
const SLICE = 1;             // seconds per internal slice
const SPEED_OF_SOUND = 343;
const TAU = Math.PI * 2;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// How a channel eases while a transition is under way. Precipitation starts after the cloud has built and stops
// before it clears, and lightning only fires well inside a storm.
const EASE = { rain: [[0.3, 1], [0, 0.7]], snow: [[0.3, 1], [0, 0.7]], storm: [[0.5, 1], [0, 0.5]] };
const FULL = [0, 1];

function checkPreset(name, preset) {
  for (const channel of CHANNELS) finite(preset[channel], `preset ${name}.${channel}`);
  for (const channel of ['cloud', 'rain', 'snow', 'fog', 'gust', 'storm']) {
    if (preset[channel] < 0 || preset[channel] > 1) throw new RangeError(`preset ${name}.${channel} must be 0..1`);
  }
  if (preset.wind < 0) throw new RangeError(`preset ${name}.wind must be nonnegative`);
  return Object.freeze({ ...preset });
}

export function createWeatherSystem({
  seed = 1, quality = 'high', emit = () => {}, kind = 'clear', auto = false, hour = 12,
  presets = null, states = null, schedule = WEATHER_SCHEDULE, climate = null, budgets = null,
  defaultTransitionS = 45, autoTransitionS = [60, 150], clearVisibilityM = 2000,
  wetRisePerS = 0.05, wetDryPerS = 1 / 240, puddleRisePerS = 1 / 150, puddleDryPerS = 1 / 700,
  snowRisePerS = 1 / 180, snowMeltPerCPerS = 1 / 3000,
} = {}) {
  if (typeof emit !== 'function') throw new TypeError('emit must be a function');
  finite(seed, 'seed');
  positive(defaultTransitionS, 'defaultTransitionS', true);
  positive(clearVisibilityM, 'clearVisibilityM');
  const table = {};
  for (const name of WEATHER_KINDS) table[name] = WEATHER_PRESETS[name];
  for (const [name, preset] of Object.entries(presets ?? {})) {
    if (!/^[a-z][a-z0-9_-]*$/i.test(name)) throw new RangeError(`Invalid preset name: ${name}`);
    table[name] = checkPreset(name, { ...(table[name] ?? WEATHER_PRESETS.clear), ...preset });
  }
  if (!table[kind]) throw new RangeError(`Unknown weather kind: ${kind}`);
  const allowed = new Set(states ?? Object.keys(table));
  const weatherClimate = { ...WEATHER_CLIMATE, ...climate };
  const tiers = tierState(quality);
  let emitter = emit;

  const schedRng = createRng(subSeed(seed, 'schedule'));
  const windRng = createRng(subSeed(seed, 'wind'));
  const skyRng = createRng(subSeed(seed, 'lightning'));
  const phases = Array.from({ length: 5 }, () => windRng.next() * TAU);

  const cur = {};
  const from = {};
  for (const channel of CHANNELS) cur[channel] = from[channel] = table[kind][channel];
  let target = kind, previous = kind, progress = 1, transitionLen = 1, clock = 0, disposed = false;
  let isAuto = Boolean(auto), overridden = false, holdUntil = Infinity, nextChangeAt = Infinity, hourNow = hour;
  let wetness = 0, puddles = 0, snowCover = 0;
  let temperatureC = 0, windSpeed = 0, windAngle = windRng.next() * TAU, windGoal = windAngle, gustFactor = 0;
  const wind = [0, 0, 0];
  let precipType = 'none';
  let wasWet = false, wasPuddles = false, wasCovered = false, wasSettled = true;
  let nextStrikeAt = Infinity, flashAge = Infinity, strokes = [], lastStrike = null;
  const thunder = [];
  const queue = [];
  let flushing = false;

  const post = (name, data) => { queue.push([name, data]); };
  function flush() {
    if (flushing) return;
    flushing = true;
    try { while (queue.length) { const [name, data] = queue.shift(); emitter(name, data); } } finally { flushing = false; }
  }
  const live = () => { if (disposed) throw new Error('Weather system is disposed'); };
  const dwellFor = name => { const [a, b] = schedule.dwell?.[name] ?? [240, 600]; return a + (b - a) * schedRng.next(); };
  const transitionFor = () => autoTransitionS[0] + (autoTransitionS[1] - autoTransitionS[0]) * schedRng.next();

  function pickNext(rng, from) {
    const weights = schedule.next?.[from] ?? { clear: 1 };
    let total = 0;
    const options = [];
    for (const [name, weight] of Object.entries(weights)) {
      if (!table[name] || !allowed.has(name) || name === from) continue;
      const w = weight * (name === 'snow' ? weatherClimate.snowiness : 1);
      if (w > 0) { options.push([name, w]); total += w; }
    }
    if (!options.length) return table.clear && from !== 'clear' ? 'clear' : from;
    let pick = rng.next() * total;
    for (const [name, w] of options) { pick -= w; if (pick <= 0) return name; }
    return options[options.length - 1][0];
  }

  function easeOf(channel, rising) {
    const e = EASE[channel];
    return e ? (rising ? e[0] : e[1]) : FULL;
  }

  function blend() {
    const goal = table[target];
    const t = progress;
    for (const channel of CHANNELS) {
      const a = from[channel], b = goal[channel];
      if (t >= 1) { cur[channel] = b; continue; }
      const [lo, hi] = easeOf(channel, b > a);
      cur[channel] = a + (b - a) * smooth(lo, hi, t);
    }
    const daily = weatherClimate.baseC + weatherClimate.diurnalC * Math.cos((hourNow - 15) / 24 * TAU);
    temperatureC = clamp(daily + cur.tempC, cur.minC, cur.maxC);
  }

  function startTransition(name, seconds, cause) {
    previous = target;
    for (const channel of CHANNELS) from[channel] = cur[channel];
    target = name;
    transitionLen = Math.max(seconds, 1e-6);
    progress = seconds > 0 ? 0 : 1;
    // A change of weather brings a change of wind: turn by up to a quarter circle either way.
    windGoal = windAngle + (windRng.next() - 0.5) * Math.PI;
    blend();
    wasSettled = progress >= 1;
    post('weather:change', { from: previous, to: target, transitionS: seconds, cause, time: clock });
    if (progress >= 1) { wasSettled = true; post('weather:settled', { kind: target, time: clock }); }
  }

  function scheduleNext(at) { nextChangeAt = isAuto && !overridden ? at + dwellFor(target) : Infinity; }

  function strikeInterval() {
    const mean = 45 + (8 - 45) * cur.storm;
    return clamp(-Math.log(1 - skyRng.next()) * mean, 2, 80);
  }

  function strike() {
    const near = skyRng.next();
    const distanceM = Math.round(250 + near * near * 6000);
    const intensity = clamp((0.45 + 0.55 * skyRng.next()) * (1.15 - distanceM / 9000), 0.15, 1);
    const count = 1 + (skyRng.next() < 0.5 ? 1 : 0) + (skyRng.next() < 0.2 ? 1 : 0);
    strokes = [];
    let at = 0;
    for (let i = 0; i < count; i++) {
      strokes.push({ at, power: intensity * (1 - 0.28 * i) });
      at += 0.09 + skyRng.next() * 0.12;
    }
    flashAge = 0;
    const bearing = skyRng.next() * TAU;
    lastStrike = { intensity, distanceM, bearing, strokes: count, cloudToGround: distanceM < 1500, time: clock };
    post('weather:lightning', { ...lastStrike });
    if (thunder.length < 8) thunder.push({ at: clock + distanceM / SPEED_OF_SOUND, intensity, distanceM, bearing });
  }

  function advance(h) {
    clock += h;
    // Scheduler: changes fire at their exact time, however long the step.
    if (overridden && holdUntil <= clock) {
      overridden = false; holdUntil = Infinity;
      scheduleNext(clock);
    }
    while (!overridden && isAuto && nextChangeAt <= clock) {
      const at = nextChangeAt;
      const name = pickNext(schedRng, target);
      const seconds = transitionFor();
      const keep = clock;
      clock = at;
      if (name !== target) startTransition(name, seconds, 'schedule');
      clock = keep;
      // The dwell counts from the start of the change, plus the time the transition itself needs.
      nextChangeAt = at + seconds + dwellFor(target);
    }
    if (progress < 1) {
      progress = Math.min(1, progress + h / transitionLen);
      if (progress > 1 - 1e-9) progress = 1;
      if (progress >= 1 && !wasSettled) { wasSettled = true; post('weather:settled', { kind: target, time: clock }); }
    }
    blend();

    // Wind: slow veer towards a new heading after each change, a gust field from three incommensurate waves.
    const veer = windGoal - windAngle;
    windAngle += veer * (1 - Math.exp(-h / 45));
    const n = 0.5 + 0.5 * (0.5 * Math.sin(clock * 0.9 + phases[0]) + 0.3 * Math.sin(clock * 2.1 + phases[1]) + 0.2 * Math.sin(clock * 4.7 + phases[2]));
    gustFactor = smooth(0.45, 0.95, n) * cur.gust;
    windSpeed = cur.wind * (0.8 + 0.4 * n) + cur.wind * 1.1 * gustFactor;
    const heading = windAngle + 0.3 * Math.sin(clock * 0.05 + phases[3]);
    wind[0] = Math.cos(heading) * windSpeed;
    wind[1] = 0;
    wind[2] = Math.sin(heading) * windSpeed;

    // Surfaces.
    const rainI = cur.rain, snowI = cur.snow;
    const warm = temperatureC > 0.5;
    let melt = 0;
    if (snowCover > 0 && warm) melt = (temperatureC - 0.5) * snowMeltPerCPerS + rainI * snowCover / 120;
    const dry = wetDryPerS * (1 + 0.5 * clamp(windSpeed / 12, 0, 1)) * (1 - 0.6 * cur.cloud) * (temperatureC > 0 ? 1 : 0.3);
    const rise = rainI * wetRisePerS + (warm ? snowI * wetRisePerS * 0.3 : 0) + cur.fog * 0.002 + melt * 6;
    wetness = clamp(wetness + (rise - (rainI < 0.05 ? dry : 0)) * h, 0, 1);
    const puddleRise = Math.max(0, rainI - 0.22) * puddleRisePerS + melt * 2;
    const puddleDry = rainI <= 0.22 && melt === 0 ? puddleDryPerS * (temperatureC > 0 ? 1 : 0.2) : 0;
    puddles = clamp(puddles + (puddleRise - puddleDry) * h, 0, 1);
    wetness = Math.max(wetness, puddles * 0.9);
    if (snowI > 0.05 && temperatureC <= 0.5) snowCover = clamp(snowCover + snowI * snowRisePerS * h, 0, 1);
    else if (melt > 0) snowCover = clamp(snowCover - melt * h, 0, 1);

    // Lightning and thunder.
    if (cur.storm > 0.2) {
      if (nextStrikeAt === Infinity) nextStrikeAt = clock + strikeInterval();
      else if (clock >= nextStrikeAt) { strike(); nextStrikeAt = clock + strikeInterval(); }
    } else nextStrikeAt = Infinity;
    if (flashAge !== Infinity) { flashAge += h; if (flashAge > 1.5) flashAge = Infinity; }
    while (thunder.length && thunder[0].at <= clock) {
      const { intensity, distanceM, bearing, at } = thunder.shift();
      post('weather:thunder', { intensity, distanceM, bearing, delayS: distanceM / SPEED_OF_SOUND, time: at });
    }

    // Edge events with hysteresis.
    const intensity = Math.max(rainI, snowI);
    const type = intensity < (precipType === 'none' ? 0.03 : 0.015) ? 'none' : rainI >= snowI ? 'rain' : 'snow';
    if (type !== precipType) {
      precipType = type;
      post('weather:precipitation', { type, intensity });
    }
    if (wetness > 0.12 && !wasWet) { wasWet = true; post('weather:wetness', { wet: true, wetness, puddles }); }
    else if (wetness < 0.06 && wasWet) { wasWet = false; post('weather:wetness', { wet: false, wetness, puddles }); }
    if (puddles > 0.2 && !wasPuddles) { wasPuddles = true; post('weather:puddles', { formed: true, puddles }); }
    else if (puddles < 0.08 && wasPuddles) { wasPuddles = false; post('weather:puddles', { formed: false, puddles }); }
    if (snowCover > 0.15 && !wasCovered) { wasCovered = true; post('weather:snow-cover', { covered: true, snowCover }); }
    else if (snowCover < 0.05 && wasCovered) { wasCovered = false; post('weather:snow-cover', { covered: false, snowCover }); }
  }

  function flashValue() {
    if (flashAge === Infinity) return 0;
    let level = 0;
    for (const stroke of strokes) {
      const age = flashAge - stroke.at;
      if (age >= 0) level = Math.max(level, stroke.power * Math.exp(-age / 0.055));
    }
    return level < 0.004 ? 0 : level;
  }

  const fogDensity = () => clamp(cur.fog, 0, 1);

  blend();
  scheduleNext(0);

  const api = {
    get quality() { return tiers.quality; },
    setQuality(tier) { live(); tiers.setQuality(tier); },
    /** The adapter budget of the current tier (particles, splashes, wet-surface level). Overridable with options.budgets. */
    get budget() { return { ...WEATHER_BUDGETS[tiers.quality], ...budgets?.[tiers.quality] }; },
    setEmitter(fn) { live(); if (typeof fn !== 'function') throw new TypeError('emitter must be a function'); emitter = fn; },

    step(dt) {
      if (disposed) return;
      positive(dt, 'dt', true);
      if (dt > MAX_STEP) throw new RangeError(`dt exceeds ${MAX_STEP} seconds`);
      let left = dt;
      while (left > 1e-9) { const h = Math.min(left, SLICE); left -= h; advance(h); }
      flush();
    },

    // --- state of the sky
    get kind() { return target; },
    get previousKind() { return previous; },
    get transition() { return progress; },
    get transitioning() { return progress < 1; },
    get timeS() { return clock; },
    get kinds() { return Object.keys(table); },
    get cloudCover() { return cur.cloud; },
    get rainIntensity() { return cur.rain; },
    get snowIntensity() { return cur.snow; },
    get precipitationType() { return precipType; },
    /** 0..1, the larger of rain and snow. */
    get precipitationIntensity() { return Math.max(cur.rain, cur.snow); },
    /** Mean wind plus gusts as [x, y, z] in m/s, the direction the air moves towards. The array is reused: copy it to keep it. */
    get wind() { return wind; },
    get windSpeed() { return windSpeed; },
    get windDirection() { return Math.atan2(wind[2], wind[0]); },
    get gust() { return gustFactor; },
    get fogDensity() { return fogDensity(); },
    /** Visibility in metres through the weather alone (1 = about 40 m). */
    get visibilityM() { return Math.max(40, clearVisibilityM * Math.pow(1 - fogDensity(), 3)); },
    get temperatureC() { return temperatureC; },
    /** 0..1 how much direct sun the sky lets through. */
    get sunlight() { return clamp(1 - 0.78 * cur.cloud - 0.12 * Math.max(cur.rain, cur.snow), 0.08, 1); },
    /** Current lightning flash, 0..1. It decays in about 0.3 s; read it each frame. */
    get lightning() { return flashValue(); },
    get lastLightning() { return lastStrike ? { ...lastStrike } : null; },
    /** 0..1: the sky is stormy enough that lightning can fire. */
    get stormLevel() { return cur.storm; },

    // --- surfaces
    /** 0..1 how wet exterior surfaces are. Rises with rain, dries over minutes. */
    get wetness() { return wetness; },
    /** 0..1 standing water. Needs real rain, drains slowly, keeps surfaces wet while it lasts. */
    get puddles() { return puddles; },
    get snowCover() { return snowCover; },
    /** 0..1 wet surfaces below freezing. */
    get iceRisk() { return clamp(wetness * clamp(-temperatureC / 3, 0, 1) * (1 - snowCover * 0.5), 0, 1); },

    // --- control
    get auto() { return isAuto; },
    get overridden() { return overridden; },
    /** Switch the seeded schedule on or off. A manual override pauses it until released. */
    setAuto(flag) {
      live();
      isAuto = Boolean(flag);
      if (!isAuto) nextChangeAt = Infinity;
      else if (!overridden && nextChangeAt === Infinity) nextChangeAt = clock + dwellFor(target);
    },
    /** Manual override. holdS (default forever) is how long the schedule stays paused. transitionS 0 changes at once. */
    setWeather(name, { transitionS = defaultTransitionS, holdS = Infinity } = {}) {
      live();
      if (!table[name]) throw new RangeError(`Unknown weather kind: ${name}`);
      positive(transitionS, 'transitionS', true);
      if (holdS !== Infinity) positive(holdS, 'holdS');
      overridden = true;
      holdUntil = holdS === Infinity ? Infinity : clock + holdS;
      nextChangeAt = Infinity;
      if (name !== target) startTransition(name, transitionS, 'manual');
      else if (transitionS === 0 && progress < 1) {
        progress = 1;
        blend();
        wasSettled = true;
        post('weather:settled', { kind: target, time: clock });
      }
      flush();
      return target;
    },
    /** Resume the seeded schedule from the current weather. */
    releaseOverride() {
      live();
      if (!overridden) return;
      overridden = false; holdUntil = Infinity;
      scheduleNext(clock);
    },
    /** Next kind in declaration order (the debug / cheat cycle). Returns the new kind. */
    cycle(direction = 1, options) {
      const list = Object.keys(table);
      const i = list.indexOf(target);
      return api.setWeather(list[(i + (direction < 0 ? -1 : 1) + list.length) % list.length], options);
    },
    setTimeOfDay(value) { finite(value, 'hour'); hourNow = ((value % 24) + 24) % 24; blend(); },
    /** The next count scheduled changes [{ at, inS, kind }] without consuming any randomness. Empty when off or overridden. */
    forecast(count = 3) {
      if (!isAuto || overridden || nextChangeAt === Infinity) return [];
      const rng = schedRng.clone();
      const out = [];
      let at = nextChangeAt, from = target;
      for (let i = 0; i < count; i++) {
        const name = pickNext(rng, from);
        const seconds = autoTransitionS[0] + (autoTransitionS[1] - autoTransitionS[0]) * rng.next();
        out.push({ at, inS: at - clock, kind: name });
        const [a, b] = schedule.dwell?.[name] ?? [240, 600];
        at = at + seconds + a + (b - a) * rng.next();
        from = name;
      }
      return out;
    },

    // --- readouts and integration accessors
    state() {
      return {
        kind: target, previousKind: previous, transition: progress, auto: isAuto, overridden, timeS: clock,
        cloudCover: cur.cloud, sunlight: api.sunlight,
        precipitation: { type: precipType, intensity: Math.max(cur.rain, cur.snow), rain: cur.rain, snow: cur.snow },
        wind: { vector: [...wind], speed: windSpeed, direction: api.windDirection, gust: gustFactor },
        fogDensity: fogDensity(), visibilityM: api.visibilityM, temperatureC,
        wetness, puddles, snowCover, iceRisk: api.iceRisk, lightning: flashValue(),
      };
    },
    /**
     * Tyre grip multiplier in (0, 1] for a surface: feed it to vehicle-dynamics setSurfaceGrip. Wet, puddled, snowy and icy
     * surfaces lose grip by the per-surface fractions in SURFACE_GRIP; `min` is the floor.
     */
    gripScale(surface = 'asphalt', { min = 0.4 } = {}) {
      const s = SURFACE_GRIP[surface] ?? SURFACE_GRIP.asphalt;
      const loss = s.wet * wetness + s.puddle * puddles + s.snow * snowCover + s.ice * api.iceRisk;
      return clamp(1 - loss, min, 1);
    },
    /**
     * 0..1 how strongly open-air weather works against fire: scale ignition chance and spread by (1 - suppression) and add
     * suppression to the extinguish rate. Sheltered fires (indoors, under a roof) are not affected.
     */
    fireSuppression({ sheltered = false } = {}) {
      if (sheltered) return 0;
      return clamp(cur.rain * 0.85 + cur.snow * 0.3 + wetness * 0.1, 0, 1);
    },
    /** 0..1 how much people would like to be indoors: rain, snow, storms, cold. Drives walk speed and shelter seeking. */
    shelterUrgency() {
      return clamp(Math.max(cur.rain * 0.8, cur.snow * 0.55) + cur.storm * 0.3 + (temperatureC < 0 ? 0.1 : 0), 0, 1);
    },
    /** How far a person or camera can see through the weather (metres), for perception and spawn culling. */
    visibility() { return api.visibilityM; },

    // --- checkpoint
    capture() {
      return {
        schema: WEATHER_SCHEMA, kind: target, previousKind: previous, progress, transitionLen, clock, auto: isAuto, overridden, holdUntil: holdUntil === Infinity ? null : holdUntil,
        nextChangeAt: nextChangeAt === Infinity ? null : nextChangeAt, hour: hourNow, cur: { ...cur }, from: { ...from },
        wetness, puddles, snowCover, windAngle, windGoal, phases: [...phases], rng: [schedRng.state, windRng.state, skyRng.state],
        nextStrikeAt: nextStrikeAt === Infinity ? null : nextStrikeAt, thunder: thunder.map(t => ({ ...t })), precipType,
      };
    },
    restore(saved) {
      live();
      if (saved?.schema !== WEATHER_SCHEMA || !table[saved.kind] || !table[saved.previousKind]) throw new TypeError('Invalid weather state');
      for (const channel of CHANNELS) { finite(saved.cur?.[channel], 'saved channel'); finite(saved.from?.[channel], 'saved channel'); }
      for (const value of [saved.progress, saved.transitionLen, saved.clock, saved.wetness, saved.puddles, saved.snowCover, saved.windAngle, saved.windGoal, saved.hour]) finite(value, 'saved value');
      if (!Array.isArray(saved.rng) || saved.rng.length !== 3 || !saved.rng.every(Number.isFinite)) throw new TypeError('Invalid weather state');
      target = saved.kind; previous = saved.previousKind; progress = clamp(saved.progress, 0, 1); transitionLen = Math.max(saved.transitionLen, 1e-6);
      clock = saved.clock; isAuto = Boolean(saved.auto); overridden = Boolean(saved.overridden);
      holdUntil = saved.holdUntil ?? Infinity; nextChangeAt = saved.nextChangeAt ?? Infinity; hourNow = saved.hour;
      for (const channel of CHANNELS) { cur[channel] = saved.cur[channel]; from[channel] = saved.from[channel]; }
      wetness = clamp(saved.wetness, 0, 1); puddles = clamp(saved.puddles, 0, 1); snowCover = clamp(saved.snowCover, 0, 1);
      windAngle = saved.windAngle; windGoal = saved.windGoal;
      if (Array.isArray(saved.phases) && saved.phases.length === phases.length && saved.phases.every(Number.isFinite)) phases.splice(0, phases.length, ...saved.phases);
      [schedRng.state, windRng.state, skyRng.state] = saved.rng;
      nextStrikeAt = saved.nextStrikeAt ?? Infinity;
      thunder.length = 0;
      for (const t of saved.thunder ?? []) thunder.push({ at: t.at, intensity: t.intensity, distanceM: t.distanceM, bearing: t.bearing });
      precipType = saved.precipType === 'rain' || saved.precipType === 'snow' ? saved.precipType : 'none';
      flashAge = Infinity; strokes = [];
      wasSettled = progress >= 1; wasWet = wetness > 0.06; wasPuddles = puddles > 0.08; wasCovered = snowCover > 0.05;
      queue.length = 0;
      blend();
      post('weather:change', { from: previous, to: target, transitionS: 0, cause: 'restore', time: clock });
      flush();
    },
    dispose() { disposed = true; queue.length = 0; thunder.length = 0; },
  };
  return api;
}
