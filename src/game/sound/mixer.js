import { createAudioSystem } from '../../vendor/extensions/audio/system.js';
import materials from '../../vendor/extensions/audio/sound_materials.json' with { type: 'json' };
import { generated, renderCue } from './synthesis.js';
import { scannerBank, scannerSounds } from './scanner.js';
import { requireVendor } from '../vendor-capabilities.js';

const samples = ['footstep_concrete', 'footstep_grass', 'footstep_metal', 'footstep_wood',
  'contact_metal_hard', 'contact_metal_medium', 'contact_metal_light', 'contact_concrete_hard',
  'contact_concrete_medium', 'contact_concrete_light', 'contact_wood_light',
  'glass_shatter_large', 'glass_shatter_small', 'door_hinge_creak', 'slide_loop_hard'];
const data = { ...materials, sounds: { ...materials.sounds, ...scannerSounds } };
for (const key of samples) data.sounds[key] = { ...data.sounds[key], variants: 1 };
for (const key of generated) data.sounds[key] = { variants: 1, gain: 1, gap: .025 };
const generatedFiles = new Map(generated.map(key => [key + '_01.ogg', key]));
const tiers = { MINIMAL: 'low', LOW: 'low', MEDIUM: 'mid', HIGH: 'high' };
const defaults = { master: .7, sfx: .8, vehicles: .65, weapons: .8, ambience: .32, ui: .7, voice: .65, radio: .6 };
const volumeKey = 'opencity.sound';
const clamp = (n, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));

export function createSound({ blocked, trace = false }) {
  const loadScanner = scannerBank();
  const levels = { ...defaults };
  let muted = false, disposed = false, ready = false, preload, duckUntil = 0, rays = 0, resume;
  let listener = [0, 0, 0], loopTimer, analyser, meter, radioGain;
  try {
    const saved = JSON.parse(localStorage.getItem(volumeKey));
    for (const key in levels) if (Number.isFinite(saved?.levels?.[key])) levels[key] = clamp(saved.levels[key]);
    muted = saved?.muted === true;
  } catch { /* Storage can be disabled. */ }

  // The test build measures the final mix: everything, including the radio, ends in this analyser.
  const tap = trace ? context => {
    if (!analyser) {
      analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      meter = new Float32Array(analyser.fftSize);
      analyser.connect(context.destination);
    }
    return analyser;
  } : null;
  const pool = createAudioSystem({
    createContext() {
      const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      const context = new Context();
      return context;
    },
    destination: tap,
    busGains: Object.fromEntries(Object.entries(levels).filter(([bus]) => bus !== 'master')),
    filterAllTiers: true, stereoOnLow: true,
    data, quality: 'mid', masterGain: muted ? 0 : levels.master,
    assetURL: path => new URL(path, document.baseURI).href,
    acoustics: { path: () => ({ lossDb: 20 }) },
    fetchBuffer(url) {
      const file = url.split('/').pop();
      const scanner = file.slice(0, -7);
      if (Object.hasOwn(scannerSounds, scanner)) return loadScanner(scanner);
      const key = generatedFiles.get(file);
      if (key) return renderCue(key);
      return fetch(url).then(response => {
        if (!response.ok) throw new Error('Audio fetch failed: ' + response.status);
        return response.arrayBuffer();
      });
    },
  });
  requireVendor('audio', pool);
  const active = new Map(), events = [];
  const routed = typeof pool.setBusGain === 'function';
  let duckTimer;
  const audible = () => ready && !muted && pool.context?.state === 'running';
  function stopAll() {
    pool.stopAll();
    active.clear();
    clearTimeout(loopTimer);
    loopTimer = undefined;
    clearTimeout(duckTimer);
    duckUntil = 0;
    refreshBusLevels();
  }
  function save() {
    pool.setMasterGain(muted ? 0 : levels.master);
    refreshBusLevels();
    try { localStorage.setItem(volumeKey, JSON.stringify({ levels, muted })); } catch { /* Optional storage. */ }
  }
  function gainFor(bus, gain) {
    const duck = (pool.context?.currentTime ?? 0) < duckUntil && (bus === 'vehicles' || bus === 'ambience' || bus === 'radio');
    return gain * levels[bus] * (duck ? .44 : 1);
  }
  // The radio streams around the voice pool, so it takes the master level and the mute itself.
  function refreshRadio() {
    if (radioGain) radioGain.gain.setTargetAtTime(muted ? 0 : levels.master * gainFor('radio', 1), radioGain.context.currentTime, .03);
  }
  function refreshBusLevels() {
    refreshRadio();
    if (!routed) return;
    for (const bus in levels) if (bus !== 'master' && bus !== 'radio') pool.setBusGain(bus, gainFor(bus, 1));
  }
  function duck() {
    duckUntil = pool.context.currentTime + .28;
    refreshBusLevels();
    if (!routed) return;
    clearTimeout(duckTimer);
    duckTimer = setTimeout(() => { duckUntil = 0; refreshBusLevels(); }, 280);
  }
  function roomAt(position, entry) {
    if (!position || !blocked) return null;
    const time = pool.context.currentTime;
    if (entry?.rayAt > time) return entry.room;
    const dx = (position.x ?? position[0]) - listener[0];
    const dy = (position.y ?? position[1]) - listener[1];
    const dz = (position.z ?? position[2]) - listener[2];
    let room = null;
    if (dx*dx + dy*dy + dz*dz > 9 && dx*dx + dz*dz < 1600) {
      rays++;
      if (blocked(listener, position)) room = 1;
    }
    if (entry) { entry.rayAt = time + .22; entry.room = room; }
    return room;
  }
  function record(key, bus, gain, room) {
    if (!trace) return;
    if (events.length === 100) events.shift();
    events.push({ key, bus, gain, occluded: !!room, time: pool.context.currentTime });
  }
  function play(key, { bus = 'weapons', gain = .55, position, priority = 4, rate = 1, minGap, sourceId } = {}) {
    if (!audible()) return false;
    const room = roomAt(position), volume = gainFor(bus, gain);
    if (!volume || !pool.play(key, { position, room, gain: routed ? gain : volume, bus, priority, rate, minGap, sourceId })) return false;
    if (key === 'shot' || key === 'rifle' || key === 'explosion') duck();
    record(key, bus, volume, room);
    return true;
  }
  function reap() {
    clearTimeout(loopTimer);
    loopTimer = undefined;
    if (!audible() || !active.size) return;
    const time = pool.context.currentTime;
    let next = Infinity;
    for (const [id, entry] of active) {
      if (time >= entry.expires) {
        pool.stopLoop(entry.handle);
        active.delete(id);
      } else next = Math.min(next, entry.expires);
    }
    pool.step();
    if (Number.isFinite(next)) loopTimer = setTimeout(reap, Math.max(12, (next - time) * 1000));
  }
  function outputLevel() {
    if (!meter) return null;
    analyser.getFloatTimeDomainData(meter);
    let sum = 0;
    for (const value of meter) sum += value * value;
    return Math.sqrt(sum / meter.length);
  }
  let voiceGain = null;
  return {
    play, audible, preload: pool.preload,
    unlock() {
      if (disposed || globalThis.navigator?.userActivation?.isActive === false) return false;
      if (!resume && (!pool.context || pool.context.state !== 'running')) {
        resume = pool.resume().then(ok => {
          if (!ok || disposed) return;
          if (!preload) {
            pool.context.addEventListener('statechange', () => {
              if (pool.context?.state !== 'running') stopAll();
            });
            preload = pool.preload([...generated, ...samples]).then(() => { ready = !disposed; });
          }
        }).finally(() => { resume = null; });
      }
      return true;
    },
    setQuality(tier) {
      const next = tiers[tier];
      if (!next) return;
      const limit = tier === 'MINIMAL' ? 8 : Infinity;
      if (next !== pool.quality) { stopAll(); pool.setQuality(next); }
      pool.setVoiceLimit(limit);
    },
    /** The radio's output node, once the context is running: { context, input }. Null before the first gesture. */
    radioBus() {
      const context = pool.context;
      if (disposed || !context || context.state !== 'running') return null;
      if (radioGain?.context !== context) {
        radioGain = context.createGain();
        radioGain.gain.value = muted ? 0 : levels.master * levels.radio;
        radioGain.connect(tap?.(context) ?? context.destination);
      }
      return { context, input: radioGain };
    },
    /** V2 barks: the voice output { context, input } once audio runs (null before). Its level is master x voice. */
    voiceBus() {
      const context = pool.context;
      if (disposed || !context || context.state !== 'running') return null;
      if (voiceGain?.context !== context) {
        voiceGain = context.createGain();
        voiceGain.connect(analyser ?? context.destination);
      }
      voiceGain.gain.value = muted ? 0 : levels.master * levels.voice;
      return { context, input: voiceGain };
    },
    setListener(position, forward, up) {
      listener = position;
      pool.setListener(...position, ...forward, ...up);
      pool.setListenerRoom(0);
    },
    setVolume(bus, value) {
      if (Object.hasOwn(levels, bus) && Number.isFinite(value)) { levels[bus] = clamp(value); save(); }
    },
    toggleMute() { muted = !muted; if (muted) stopAll(); save(); return muted; },
    getSettings: () => ({ levels: { ...levels }, muted }),
    cancelPendingStarts: stopAll,
    loop(id, key, { position, gain, rate = 1, bus = 'vehicles', priority = 3, ttl = .3 }) {
      if (!audible()) return;
      const time = pool.context.currentTime;
      let entry = active.get(id);
      if (entry?.key !== key) {
        if (entry) pool.stopLoop(entry.handle);
        entry = { key };
        active.set(id, entry);
      }
      entry.expires = time + ttl;
      const room = roomAt(position, entry), volume = gainFor(bus, gain);
      const options = { position, room, bus, gain: routed ? gain : volume, rate, priority };
      if (trace) { entry.level = volume; entry.rate = rate; }
      if (!pool.updateLoop(entry.handle, options)) {
        entry.handle = pool.startLoop(key, options);
        if (entry.handle) record(key, bus, volume, room);
      }
      if (loopTimer === undefined) reap();
    },
    stopLoop(id) {
      const entry = active.get(id);
      if (!entry) return;
      pool.stopLoop(entry.handle);
      active.delete(id);
    },
    step() { if (active.size && loopTimer === undefined) reap(); },
    stats: () => ({ ...pool.stats(), unlocked: pool.context?.state === 'running', ready, muted,
      levels: { ...levels }, loops: pool.loopCount, rms: outputLevel(),
      audioTime: pool.context?.currentTime ?? 0, rays, events: events.slice(),
      loopState: trace ? [...active].filter(([, entry]) => entry.handle).map(([id, entry]) =>
        ({ id, key: entry.key, gain: entry.level, rate: entry.rate, occluded: !!entry.room })) : undefined,
    }),
    dispose() { disposed = true; stopAll(); pool.dispose(); },
  };
}
