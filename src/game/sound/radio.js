import { createSchedule, hashText, normalizeManifest } from './radio-schedule.js';

// Car radio (goal C9). Content is streamed from public/audio/radio/stations.json through two reusable
// HTMLAudioElements routed into WebAudio (nothing is decoded into memory), and only the station that is
// tuned in is ever loaded. See docs/C9_RADIO_NOTES.md for the manifest format.

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const OPEN_HZ = 20000, MUFFLED_HZ = 650;
// How the radio behaves per quality tier. LOW and MINIMAL skip the crossfade and the camera muffle.
const TIERS = {
  HIGH:    { crossfade: .5, preload: 14, muffle: true },
  MEDIUM:  { crossfade: .35, preload: 12, muffle: true },
  LOW:     { crossfade: 0, preload: 8, muffle: false },
  MINIMAL: { crossfade: 0, preload: 6, muffle: false },
};

/** Lowpass cutoff for a camera `meters` from the car. The chase boom reaches about 10 m, so only a camera that has really left the car dulls it. */
export function muffleCutoff(meters) {
  const away = clamp((meters - 13) / 7, 0, 1);
  return OPEN_HZ * (MUFFLED_HZ / OPEN_HZ) ** away;
}

export function createRadio({ audio, manifestURL, clock = () => Date.now() / 1000, enabled = true }) {
  let stations = [], problems = [], loading = null, loadError = null;
  let carId = null, index = -1, wanted = false, tier = 'MEDIUM', token = 0, lastSeen = 0, paused = false;
  let graph = null, live = null, toast = null, toastTimer, watchdog, advanceTimer, preloadTimer, cursor = null, muffleAt = 0;
  let started = 0, starts = 0, outside = OPEN_HZ;
  const memory = new Map(), salt = Math.random() * 4294967296 >>> 0;
  const config = () => TIERS[tier];

  // ---- manifest -----------------------------------------------------------------------------------
  function load() {
    if (!loading) {
      loading = fetch(manifestURL(), { cache: 'no-cache' }).then(response => {
        if (!response.ok) throw new Error('stations.json ' + response.status);
        return response.json().then(json => normalizeManifest(json, response.url || manifestURL()));
      }).then(result => {
        problems = result.problems;
        stations = result.stations.map(station => ({ ...station, schedule: createSchedule(station) }));
        for (const problem of problems) console.warn('[radio]', problem);
      }, error => { loadError = String(error?.message ?? error); console.warn('[radio]', loadError); });
    }
    return loading;
  }

  // ---- audio graph --------------------------------------------------------------------------------
  function ensureGraph() {
    const bus = audio.radioBus();
    if (!bus) return null;
    if (graph?.context === bus.context) return graph;
    const context = bus.context;
    const fader = context.createGain(), lowpass = context.createBiquadFilter(), mix = context.createGain();
    fader.gain.value = 0;
    lowpass.type = 'lowpass';
    lowpass.frequency.value = OPEN_HZ;
    lowpass.Q.value = .6;
    mix.connect(lowpass);
    lowpass.connect(fader);
    fader.connect(bus.input);
    const slots = [0, 1].map(() => {
      const el = new Audio();
      el.preload = 'none';
      el.crossOrigin = 'anonymous';
      const gain = context.createGain();
      gain.gain.value = 0;
      context.createMediaElementSource(el).connect(gain);
      gain.connect(mix);
      return { el, gain, item: null, url: '', token: 0, retire: undefined };
    });
    graph = { context, fader, lowpass, mix, slots };
    return graph;
  }

  function ramp(param, value, seconds) {
    const time = graph.context.currentTime;
    param.cancelScheduledValues(time);
    param.setValueAtTime(param.value, time);
    param.linearRampToValueAtTime(value, time + Math.max(.005, seconds));
  }

  function staticBurst(seconds = .3, level = .16) {
    const { context, mix } = graph;
    const length = Math.ceil(context.sampleRate * seconds), buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    let low = 0;
    for (let i = 0; i < length; i++) {
      low += (Math.random() * 2 - 1 - low) * .6;
      data[i] = low * (1 - i / length) ** 2;
    }
    const source = context.createBufferSource(), gain = context.createGain();
    source.buffer = buffer;
    gain.gain.value = level;
    source.connect(gain);
    gain.connect(mix);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    source.start();
  }

  // ---- playback -----------------------------------------------------------------------------------
  const sourceFor = (el, item) => item.srcs.find(src => {
    const type = /\.(ogg|oga)(\?|$)/i.test(src) ? 'audio/ogg; codecs=vorbis' : /\.opus(\?|$)/i.test(src) ? 'audio/ogg; codecs=opus' :
      /\.mp3(\?|$)/i.test(src) ? 'audio/mpeg' : /\.(m4a|aac)(\?|$)/i.test(src) ? 'audio/mp4' : /\.wav(\?|$)/i.test(src) ? 'audio/wav' : '';
    return !type || el.canPlayType(type) !== '';
  }) ?? item.srcs[0];

  function retire(slot, seconds) {
    clearTimeout(slot.retire);
    slot.token = 0;
    if (!slot.item && !slot.url) return;
    if (graph) ramp(slot.gain.gain, 0, seconds);
    slot.retire = setTimeout(() => {
      slot.el.pause();
      slot.el.removeAttribute('src');
      slot.el.load();
      slot.item = null;
      slot.url = '';
    }, seconds * 1000 + 40);
  }

  // A slot that is not the one on air: a free one, or the other one cut short.
  function idleSlot() {
    const free = graph.slots.find(slot => slot !== live && !slot.item);
    if (free) return free;
    const other = graph.slots.find(slot => slot !== live);
    retire(other, .05);
    return other;
  }

  // Starts `cur` (a schedule cursor) on the idle slot, fading it in over `fade` seconds.
  function play(cur, fade, station, myToken) {
    const slot = idleSlot();
    clearTimeout(slot.retire);
    slot.token = myToken;
    slot.item = cur.item;
    const { el } = slot;
    const url = sourceFor(el, cur.item);
    const begin = () => {
      if (slot.token !== myToken || myToken !== token) return;
      const offset = clamp(clock() + station.schedule.phase - cur.startsAt, 0, cur.item.duration);
      if (offset >= cur.item.duration - .25) return follow(cur, station, myToken);
      try { if (offset > .05) el.currentTime = offset; } catch { /* Seeking before metadata is retried on play. */ }
      el.play().then(() => {
        if (slot.token !== myToken || !graph) return;
        slot.gain.gain.cancelScheduledValues(graph.context.currentTime);
        slot.gain.gain.setValueAtTime(0, graph.context.currentTime);
        ramp(slot.gain.gain, station.gain, fade);
      }, () => {
        // Blocked autoplay or a decode failure: try the next item rather than hanging in silence.
        if (slot.token === myToken) setTimeout(() => { if (slot.token === myToken) follow(cur, station, myToken); }, 800);
      });
    };
    el.onerror = () => { if (slot.token === myToken) setTimeout(() => follow(cur, station, myToken), 600); };
    el.onended = () => { if (slot.token === myToken && cursor === cur) follow(cur, station, myToken, true); };
    if (slot.url === url && el.readyState >= 1) begin();
    else {
      slot.url = url;
      el.onloadedmetadata = begin;
      el.src = url;
      el.preload = 'auto';
      el.load();
    }
    cursor = cur;
    live = slot;
    starts++;
    schedule(cur, station, myToken);
    return slot;
  }

  // Moves on to the item after `cur` now, crossfading from the slot on air.
  function follow(cur, station, myToken, ended = false) {
    if (myToken !== token || cursor !== cur) return;
    const old = live, fade = ended ? .05 : config().crossfade;
    const slot = play(station.schedule.next(cur), fade || .02, station, myToken);
    if (old && old !== slot) retire(old, fade || .03);
  }

  // Timers: preload the next item shortly before it is needed and cut to it when the current one ends.
  function schedule(cur, station, myToken) {
    clearTimeout(advanceTimer);
    clearTimeout(preloadTimer);
    const left = Math.max(0, cur.endsAt - (clock() + station.schedule.phase));
    advanceTimer = setTimeout(() => follow(cur, station, myToken), Math.max(20, (left - config().crossfade) * 1000));
    preloadTimer = setTimeout(() => {
      if (myToken !== token || !graph) return;
      const slot = graph.slots.find(s => s !== live);
      if (!slot || slot.item) return;
      slot.url = sourceFor(slot.el, station.schedule.next(cur).item);
      slot.el.preload = 'auto';
      slot.el.src = slot.url;
      slot.el.load();
    }, Math.max(0, left - config().preload) * 1000);
  }

  function stopPlayback(seconds) {
    token++;
    clearTimeout(advanceTimer);
    clearTimeout(preloadTimer);
    cursor = null;
    live = null;
    if (graph) for (const slot of graph.slots) retire(slot, seconds);
  }

  // ---- tuning -------------------------------------------------------------------------------------
  function tune(next, announce = true) {
    stopPlayback(.12);
    index = next;
    if (carId !== null) memory.set(carId, index);
    if (announce) showToast();
    if (index < 0 || !stations[index]) return;
    wanted = true;
    startTuned();
  }

  // Needs the unlocked audio context, so it can be retried from update().
  function startTuned() {
    if (!wanted || index < 0 || !stations[index] || !ensureGraph()) return;
    wanted = false;
    const station = stations[index], myToken = ++token;
    const cur = station.schedule.locate(clock() + station.schedule.phase);
    if (!started) started = performance.now();
    staticBurst(.3);
    play(cur, .25, station, myToken);
    ramp(graph.lowpass.frequency, OPEN_HZ, .05);
    outside = OPEN_HZ;
    ramp(graph.fader.gain, paused ? .3 : 1, .35);
    watch();
  }

  function enter(id) {
    carId = id;
    started = 0;
    load().then(() => {
      if (carId !== id || !stations.length) return;
      const remembered = memory.get(id);
      tune(remembered >= -1 && remembered < stations.length ? remembered : ((hashText(String(id)) ^ salt) >>> 0) % stations.length);
    });
  }

  function exit() {
    if (carId !== null) memory.set(carId, index);
    if (memory.size > 64) memory.delete(memory.keys().next().value);
    carId = null;
    wanted = false;
    clearInterval(watchdog);
    watchdog = undefined;
    if (!graph) return;
    token++;
    clearTimeout(advanceTimer);
    clearTimeout(preloadTimer);
    cursor = null;
    live = null;
    // The door closes: the music dulls as it fades.
    ramp(graph.fader.gain, 0, .8);
    ramp(graph.lowpass.frequency, MUFFLED_HZ, .8);
    const closing = graph;
    setTimeout(() => {
      if (carId !== null || graph !== closing) return;
      for (const slot of closing.slots) retire(slot, .02);
      closing.lowpass.frequency.value = OPEN_HZ;
    }, 850);
  }

  function step(direction) {
    if (carId === null || !stations.length) return false;
    // The ring is off, then every station.
    const slots = stations.length + 1, at = index + 1;
    tune((at + direction + slots) % slots - 1);
    return true;
  }

  // A stale update (pause menu, tab hidden) leaves the radio playing quietly and muffled.
  function watch() {
    if (watchdog) return;
    watchdog = setInterval(() => {
      if (!graph || carId === null) return;
      const stale = performance.now() / 1000 - lastSeen > 1.2;
      if (stale !== paused) {
        paused = stale;
        if (index >= 0) ramp(graph.fader.gain, paused ? .3 : 1, .25);
        ramp(graph.lowpass.frequency, paused ? 900 : OPEN_HZ, .25);
      }
    }, 400);
  }

  // ---- toast --------------------------------------------------------------------------------------
  function showToast() {
    const station = stations[index];
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'radio-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');
      toast.hidden = true;
      for (const name of ['freq', 'name', 'meta']) {
        const span = document.createElement('span');
        span.className = 'radio-' + name;
        toast.append(span);
      }
      (document.getElementById('game') ?? document.body).append(toast);
    }
    const [freq, name, meta] = toast.children;
    toast.style.setProperty('--radio-accent', station?.color ?? '#9aa7a3');
    freq.textContent = station ? station.frequency : 'OFF';
    name.textContent = station ? station.name : 'Radio off';
    meta.textContent = station ? [station.genre, station.mood].filter(Boolean).join(' · ') + (station.placeholder ? ' · placeholder' : '') : '';
    toast.hidden = false;
    // Restart the CSS animation when the station changes quickly.
    toast.classList.remove('show');
    void toast.offsetWidth;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; toast.classList.remove('show'); }, 2600);
  }

  // ---- per-frame hook -----------------------------------------------------------------------------
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  return {
    /** Called every frame with the player's drive state. Cheap unless the car or the muffle changes. */
    update(now, drive, camera) {
      if (!enabled) return;
      lastSeen = performance.now() / 1000;
      const id = drive && !drive.destroyed ? drive.id : null;
      if (id !== carId) {
        if (carId !== null) exit();
        if (id !== null) enter(id);
      }
      if (carId === null) return;
      if (wanted) startTuned();
      if (!graph || !config().muffle || now < muffleAt) return;
      muffleAt = now + .1;
      // The chase camera sits well outside the car on purpose; only a camera that has really left it (photo mode,
      // a replay or free cam) dulls the radio.
      const matrix = camera.matrixWorld.elements, position = drive.position;
      const meters = distance([matrix[12], matrix[13], matrix[14]], position.x === undefined ? position : [position.x, position.y, position.z]);
      const cutoff = muffleCutoff(meters);
      if (Math.abs(cutoff - outside) < 1) return;
      outside = cutoff;
      if (!paused) graph.lowpass.frequency.setTargetAtTime(cutoff, graph.context.currentTime, .12);
    },
    step,
    tune: next => { if (carId !== null && next >= -1 && next < stations.length) tune(next); },
    setTier(next) { if (TIERS[next]) tier = next; },
    get active() { return carId !== null; },
    stats() {
      const station = stations[index];
      return {
        enabled, tier, loaded: stations.length > 0, loadError, problems: problems.slice(), stations: stations.map(item => item.name),
        carId, index, station: station?.name ?? null, item: cursor ? { kind: cursor.item.kind, title: cursor.item.title, offset: cursor.offset } : null,
        starts, paused, cutoffTarget: outside, expected: station ? (({ item, offset }) => ({ title: item.title, offset }))(station.schedule.locate(clock() + station.schedule.phase)) : null, memory: Object.fromEntries(memory),
        level: graph?.fader.gain.value ?? 0, cutoff: graph?.lowpass.frequency.value ?? 0,
        slots: graph?.slots.map(slot => ({ title: slot.item?.title ?? null, paused: slot.el.paused, time: slot.el.currentTime,
          ready: slot.el.readyState, gain: slot.gain.gain.value })) ?? [],
      };
    },
    dispose() {
      stopPlayback(.02);
      clearInterval(watchdog);
      clearTimeout(toastTimer);
      toast?.remove();
      carId = null;
      if (graph) setTimeout(() => {
        for (const slot of graph?.slots ?? []) { slot.el.pause(); slot.el.removeAttribute('src'); slot.el.load(); }
      }, 60);
    },
  };
}
