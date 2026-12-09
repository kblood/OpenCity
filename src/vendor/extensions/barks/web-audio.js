// GameSystems barks extension: a small Web Audio player for bark lines. No three.js; the Web Audio context and the output
// node are injected (the host owns the mixer), so it shares the game's context and volume.
//
// - Lazy: a line is fetched and decoded the first time it is needed (prefetch() warms likely ones).
// - Bounded: decoded buffers live in an LRU limited by bytes (maxBytes, decoded PCM size); lines that are playing are
//   never evicted. In-flight loads are de-duplicated and capped (maxLoads).
// - Envelope: each decoded line gets an amplitude envelope (envelopeRate frames per second, 0..1 bytes), computed once,
//   so a host can flap a jaw or a head without an AnalyserNode per voice: level(handle) is a table lookup.
// - A line that is not decoded within `lateness` seconds of its start is skipped (the caption still shows).

/**
 * Options: context() -> AudioContext | null, output() -> AudioNode | null, fetchBytes(url) -> Promise<ArrayBuffer>
 * (default fetch), maxBytes (8 MB), maxLoads (3), lateness (0.35 s), envelopeRate (30), stereo (StereoPanner, default true).
 */
export function createBarkPlayer({ context, output, fetchBytes = null, maxBytes = 8 * 1024 * 1024, maxLoads = 3,
  lateness = 0.35, envelopeRate = 30, stereo = true } = {}) {
  const cache = new Map();      // url -> { buffer, envelope, bytes, users }
  const loading = new Map();    // url -> Promise
  const queue = [];             // urls waiting for a load slot
  const failed = new Set();
  const playing = new Set();
  let bytes = 0, loads = 0;
  const stats = { decoded: 0, evicted: 0, hits: 0, misses: 0, late: 0, failed: 0, played: 0 };
  const fetcher = fetchBytes ?? (url => fetch(url).then(r => { if (!r.ok) throw new Error(`bark fetch ${r.status}`); return r.arrayBuffer(); }));

  function envelopeOf(buffer) {
    const data = buffer.getChannelData(0), window = Math.max(1, Math.round(buffer.sampleRate / envelopeRate));
    const frames = Math.ceil(data.length / window), env = new Uint8Array(frames);
    let peak = 1e-6;
    const rms = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      let sum = 0;
      const end = Math.min(data.length, (f + 1) * window);
      for (let i = f * window; i < end; i++) sum += data[i] * data[i];
      rms[f] = Math.sqrt(sum / Math.max(1, end - f * window));
      if (rms[f] > peak) peak = rms[f];
    }
    for (let f = 0; f < frames; f++) env[f] = Math.min(255, Math.round(255 * Math.min(1, rms[f] / peak)));
    return env;
  }

  function evict() {
    if (bytes <= maxBytes) return;
    for (const [url, entry] of cache) {
      if (bytes <= maxBytes) break;
      if (entry.users > 0) continue;
      cache.delete(url);
      bytes -= entry.bytes;
      stats.evicted++;
    }
  }

  function pump() {
    while (loads < maxLoads && queue.length) {
      const { url, resolve, reject } = queue.shift();
      loads++;
      const ctx = context();
      Promise.resolve().then(() => { if (!ctx) throw new Error('no audio context'); return fetcher(url); })
        .then(data => ctx.decodeAudioData(data))
        .then(buffer => {
          const entry = { buffer, envelope: envelopeOf(buffer), bytes: buffer.length * buffer.numberOfChannels * 4, users: 0 };
          cache.set(url, entry);
          bytes += entry.bytes;
          stats.decoded++;
          evict();
          resolve(entry);
        })
        .catch(error => { failed.add(url); stats.failed++; reject(error); })
        .finally(() => { loads--; loading.delete(url); pump(); });
    }
  }

  /** Decode (or reuse) a line. Resolves to { buffer, envelope }. */
  function load(url) {
    const hit = cache.get(url);
    if (hit) { cache.delete(url); cache.set(url, hit); stats.hits++; return Promise.resolve(hit); }
    if (failed.has(url)) return Promise.reject(new Error(`bark failed earlier: ${url}`));
    let promise = loading.get(url);
    if (!promise) {
      stats.misses++;
      promise = new Promise((resolve, reject) => queue.push({ url, resolve, reject }));
      loading.set(url, promise);
      pump();
    }
    return promise;
  }

  /**
   * Play a line now: { url, gain, pan (-1..1), rate }. Returns a handle { stop(), level(), duration, started } at once;
   * the sound starts when decoded (if within `lateness`). onDuration(seconds) reports the decoded length.
   */
  function play({ url, gain = 1, pan = 0, rate = 1, onDuration = null }) {
    const handle = { url, started: false, stopped: false, startAt: 0, duration: 0, entry: null, source: null, gainNode: null, panNode: null,
      stop() { handle.stopped = true; release(handle); },
      level() { return levelOf(handle); },
      setGain(value, pan2) { if (handle.gainNode) handle.gainNode.gain.setTargetAtTime(Math.max(0, value), handle.gainNode.context.currentTime, 0.05);
        if (handle.panNode && pan2 !== undefined) handle.panNode.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan2)), handle.panNode.context.currentTime, 0.05); },
    };
    const ctx = context(), out = output();
    if (!ctx || !out || ctx.state !== 'running' || !url) return handle;
    const requested = ctx.currentTime;
    load(url).then(entry => {
      if (handle.stopped) return;
      if (ctx.currentTime - requested > lateness) { stats.late++; return; }
      const source = ctx.createBufferSource();
      source.buffer = entry.buffer;
      source.playbackRate.value = rate;
      const g = ctx.createGain();
      g.gain.value = Math.max(0, gain);
      let node = g;
      if (stereo && ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = Math.max(-1, Math.min(1, pan));
        g.connect(p);
        node = p;
        handle.panNode = p;
      }
      source.connect(g);
      node.connect(out);
      entry.users++;
      Object.assign(handle, { entry, source, gainNode: g, started: true, startAt: ctx.currentTime, duration: entry.buffer.duration / rate });
      playing.add(handle);
      source.onended = () => release(handle);
      source.start();
      stats.played++;
      onDuration?.(handle.duration);
    }, () => {});
    return handle;
  }

  function release(handle) {
    if (!playing.delete(handle)) return;
    try { handle.source?.stop(); } catch { /* already ended */ }
    handle.source?.disconnect();
    handle.gainNode?.disconnect();
    handle.panNode?.disconnect();
    if (handle.entry) handle.entry.users--;
    evict();
  }

  function levelOf(handle) {
    if (!handle.started || handle.stopped || !handle.entry) return 0;
    const t = handle.source.context.currentTime - handle.startAt;
    const f = Math.floor(t * envelopeRate);
    const env = handle.entry.envelope;
    return f >= 0 && f < env.length ? env[f] / 255 : 0;
  }

  return {
    load, play,
    prefetch(urls) { for (const url of urls) if (!cache.has(url) && !loading.has(url) && !failed.has(url)) load(url).catch(() => {}); },
    stopAll() { for (const h of [...playing]) h.stop(); },
    stats: () => ({ ...stats, cached: cache.size, bytes, loading: loading.size, playing: playing.size }),
    dispose() { for (const h of [...playing]) h.stop(); cache.clear(); queue.length = 0; bytes = 0; },
  };
}
