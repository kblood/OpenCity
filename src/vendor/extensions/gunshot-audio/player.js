// Layered one-shot player for gunshots (Web Audio). A shot is up to four buffer sources, each a separate take:
//   crack + body + mechanics -> per-layer gains -> one dry filter (air absorption / far pop / occlusion) -> panner -> out
//   tail (environment)       -> gain -> low-pass ------------------------------------------------------> out
// Per shot: at most 4 sources, 5 gains, 2 filters and 1 panner (12 nodes), released when the last source ends. No convolution
// at run time (the tails were convolved offline). Takes are never repeated back to back; pitch and gain jitter per layer.
//
//   const shots = createGunshotPlayer({ load: file => fetch(base + file).then(r => r.arrayBuffer()), profiles });
//   shots.attach(context, weaponsBusInput);         // once the AudioContext runs
//   await shots.preload(['pistol', 'rifle']);       // the kinds the game can fire soon (others load on first use)
//   shots.setListener([x, y, z], [fx, fy, fz]);     // every frame or mix tick
//   shots.setEnvironment(environment);              // from environment.js
//   shots.fire({ sound: { kind: 'pistol', loudness: 35 }, own: true });
//   shots.fire({ sound: 'rifle', position: [x, y, z], occluded: false });
import { fileName, jitter, pickTake, resolveProfile, shotMix, TIER_LIMITS } from './mix.js';
import { tailTake } from './environment.js';

const now = () => globalThis.performance?.now?.() ?? Date.now();

export function createGunshotPlayer({ load, profiles = {}, takes = 3, quality = 'mid', random = Math.random } = {}) {
  let ctx = null, out = null, tier = TIER_LIMITS[quality] ? quality : 'mid';
  let environment = { kind: 'street', width: 22, take: 1, gain: 1 };
  const listener = { x: 0, y: 0, z: 0, rx: 1, ry: 0, rz: 0 };
  const buffers = new Map(); // file -> AudioBuffer | Promise | null (failed)
  const lastTake = new Map();
  const shots = [], tails = [];
  const stats = { fired: 0, skipped: 0, culled: 0, stolen: 0, missing: 0, nodes: 0, fireMs: 0, maxFireMs: 0, loadErrors: 0 };

  function request(file) {
    if (!ctx) return null;
    const have = buffers.get(file);
    if (have !== undefined) return have;
    const context = ctx;
    const pending = Promise.resolve()
      .then(() => load(file))
      .then(data => (data && typeof data.getChannelData === 'function') ? data : context.decodeAudioData(data))
      .then(buffer => { if (ctx === context) buffers.set(file, buffer); return buffer; })
      .catch(() => { stats.loadErrors++; buffers.set(file, null); return null; });
    buffers.set(file, pending);
    return pending;
  }
  const ready = file => {
    const buffer = buffers.get(file);
    if (buffer && typeof buffer.getChannelData === 'function') return buffer;
    if (buffer === undefined) request(file);
    return null;
  };
  function filesFor(profile) {
    const list = [];
    for (let t = 0; t < takes; t++) {
      list.push(fileName('crack', profile.bank, t), fileName('body', profile.bank, t));
      if (profile.mechanism && profile.mechanism !== 'none') list.push(fileName('mech', profile.mechanism, t));
    }
    return list;
  }

  function take(key, count) {
    const index = pickTake(count, lastTake.get(key) ?? -1, random);
    lastTake.set(key, index);
    return index;
  }
  function release(record) {
    for (const node of record.nodes) { try { node.disconnect(); } catch { /* already */ } }
    record.nodes.length = 0;
  }
  function fade(record, t = ctx.currentTime) {
    for (const gain of record.gains) { gain.gain.cancelScheduledValues(t); gain.gain.setTargetAtTime(0, t, 0.008); }
    for (const source of record.sources) { try { source.stop(t + 0.05); } catch { /* not started */ } }
  }
  // Voices are counted at the new shot's start time (shots may be scheduled ahead, e.g. a delayed distant shot), and a
  // stolen voice fades from that moment, not from now.
  function track(list, record, cap, when) {
    for (let i = list.length - 1; i >= 0; i--) if (list[i].ends <= when) list.splice(i, 1);
    while (list.length >= cap) { const old = list.shift(); fade(old, Math.max(ctx.currentTime, when)); stats.stolen++; }
    list.push(record);
  }
  function source(buffer, rate, when, gainValue, into, record) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = gainValue;
    src.connect(gain);
    gain.connect(into);
    src.start(when);
    record.sources.push(src);
    record.gains.push(gain);
    record.nodes.push(src, gain);
    record.ends = Math.max(record.ends, when + buffer.duration / rate);
    record.pending = record.sources.length;
    src.onended = () => { if (--record.pending === 0) release(record); };
    return src;
  }
  function panner(position) {
    const limits = TIER_LIMITS[tier];
    if (limits.hrtf && ctx.createPanner) {
      const p = ctx.createPanner();
      p.panningModel = 'HRTF';
      p.distanceModel = 'linear';
      p.rolloffFactor = 0; // distance gain is the mix's; the panner only places the sound
      if (p.positionX) { p.positionX.value = position[0]; p.positionY.value = position[1]; p.positionZ.value = position[2]; }
      else p.setPosition?.(position[0], position[1], position[2]);
      return p;
    }
    if (!ctx.createStereoPanner) return null;
    const p = ctx.createStereoPanner();
    const dx = position[0] - listener.x, dy = position[1] - listener.y, dz = position[2] - listener.z;
    const d = Math.hypot(dx, dy, dz);
    p.pan.value = d < 1e-3 ? 0 : Math.max(-1, Math.min(1, (dx * listener.rx + dy * listener.ry + dz * listener.rz) / d));
    return p;
  }

  /**
   * Fire one shot. Options: sound (a resolved weapon sound { kind, loudness, profile?, mechanism? } or a kind string),
   * position ([x, y, z]; omitted = on the listener), own (the listener fired it), occluded, distance (overrides the
   * listener distance; for tests and renders). Returns the mix used, or null when nothing played.
   */
  function fire({ sound = 'pistol', position = null, own = false, occluded = false, distance = null, at = null } = {}) {
    if (!ctx || !out) { stats.skipped++; return null; }
    const started = now();
    const profile = resolveProfile(sound, profiles);
    const hasPosition = Array.isArray(position) && position.every(Number.isFinite);
    const d = distance ?? (hasPosition ? Math.hypot(position[0] - listener.x, position[1] - listener.y, position[2] - listener.z) : 0);
    const mix = shotMix({ distance: d, profile, tier, own: own || !hasPosition && distance === null, occluded, environment });
    if (!mix) { stats.culled++; return null; }
    const when = (at ?? ctx.currentTime) + 0.004 + mix.delay;
    const record = { sources: [], gains: [], nodes: [], ends: 0, pending: 0 };
    const dry = ctx.createGain();
    record.nodes.push(dry);
    let head = dry;
    if (mix.filter) {
      const filter = ctx.createBiquadFilter();
      filter.type = mix.filter.type;
      filter.frequency.value = mix.filter.frequency;
      filter.Q.value = mix.filter.Q;
      dry.connect(filter);
      record.nodes.push(filter);
      head = filter;
    }
    const pan = mix.pan && hasPosition ? panner(position) : null;
    if (pan) { head.connect(pan); pan.connect(out); record.nodes.push(pan); } else head.connect(out);
    let played = 0;
    for (const layer of ['crack', 'body', 'mech']) {
      if (!(mix[layer] > 1e-4)) continue;
      const bank = layer === 'mech' ? profile.mechanism : profile.bank;
      const buffer = ready(fileName(layer, bank, take(layer + ':' + bank, takes)));
      if (!buffer) { stats.missing++; continue; }
      const j = jitter(profile, random);
      source(buffer, j.rate, when, mix[layer] * j.gain, dry, record);
      played++;
    }
    if (!played) { release(record); stats.missing++; return null; }
    track(shots, record, TIER_LIMITS[tier].shots, when);
    if (mix.tail > 1e-4) {
      const kind = environment.kind ?? 'street';
      const index = tailTake(environment, lastTake.get('tail:' + kind) ?? -1, random);
      lastTake.set('tail:' + kind, index);
      const buffer = ready(fileName('tail', kind, index));
      if (buffer) {
        const tail = { sources: [], gains: [], nodes: [], ends: 0, pending: 0 };
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = mix.tailCutoff;
        filter.connect(out);
        tail.nodes.push(filter);
        source(buffer, mix.tailRate * (1 + (random() * 2 - 1) * 0.02), when, mix.tail, filter, tail);
        track(tails, tail, TIER_LIMITS[tier].tails, when);
      } else stats.missing++;
    }
    stats.fired++;
    const ms = now() - started;
    stats.fireMs += ms;
    stats.maxFireMs = Math.max(stats.maxFireMs, ms);
    return mix;
  }

  return {
    fire,
    /** Bind (or re-bind) to a running context and the node shots connect to. Buffers are decoded per context. */
    attach(context, output) {
      if (context !== ctx) { buffers.clear(); shots.length = 0; tails.length = 0; }
      ctx = context; out = output;
    },
    detach() { for (const r of [...shots, ...tails]) { fade(r); } ctx = null; out = null; buffers.clear(); shots.length = 0; tails.length = 0; },
    /** Load the layers of these sound kinds (or resolved sounds) plus every tail; resolves when they are decoded. */
    preload(sounds = []) {
      const files = new Set();
      for (const sound of sounds) for (const file of filesFor(resolveProfile(sound, profiles))) files.add(file);
      for (const kind of ['street', 'open', 'indoor']) for (let t = 0; t < takes; t++) files.add(fileName('tail', kind, t));
      return Promise.all([...files].map(request));
    },
    setListener(position, forward, up = [0, 1, 0]) {
      listener.x = position[0]; listener.y = position[1]; listener.z = position[2];
      const [fx, fy, fz] = forward, [ux, uy, uz] = up;
      let rx = fy * uz - fz * uy, ry = fz * ux - fx * uz, rz = fx * uy - fy * ux;
      const n = Math.hypot(rx, ry, rz) || 1;
      listener.rx = rx / n; listener.ry = ry / n; listener.rz = rz / n;
    },
    setEnvironment(next) { if (next?.kind) environment = next; },
    get environment() { return environment; },
    setQuality(next) { if (TIER_LIMITS[next]) tier = next; },
    get quality() { return tier; },
    stats: () => ({ ...stats, live: shots.filter(r => r.ends > (ctx?.currentTime ?? 0)).length,
      liveTails: tails.filter(r => r.ends > (ctx?.currentTime ?? 0)).length, cached: buffers.size,
      meanFireMs: stats.fired ? stats.fireMs / stats.fired : 0, environment: environment.kind, tier }),
  };
}
