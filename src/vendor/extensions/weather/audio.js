// Optional audio hook: rain, wind and thunder on a Web Audio graph. Takes the AudioContext as a parameter (no globals), so it
// runs on any compatible context and is testable with a stub. Everything is synthesised from one looping noise buffer, so it
// needs no sound files. A game with its own mixer can ignore this and read weather.rainIntensity / windSpeed / the
// 'weather:thunder' event itself (OpenCity does).
//
//   const audio = createWeatherAudio({ context, destination: mixer.ambience, weather, on: host.on });
//   each frame: audio.update(dt)

export function createWeatherAudio({ context, destination = null, weather, on = null, volume = 1, seed = 7 } = {}) {
  if (!context?.createGain || !context?.createBufferSource || !weather) throw new TypeError('Weather audio needs an AudioContext and a weather system');
  const sink = destination ?? context.destination;
  const master = context.createGain();
  master.gain.value = volume;
  master.connect(sink);

  let s = (seed >>> 0) || 1;
  const rand = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const length = Math.floor(context.sampleRate * 2);
  const buffer = context.createBuffer(1, length, context.sampleRate);
  const data = buffer.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < length; i++) {            // pink-ish noise (Paul Kellet's economy filter)
    const white = rand() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046; b1 = 0.963 * b1 + white * 0.2965164; b2 = 0.57 * b2 + white * 1.0526913;
    data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.2;
  }
  const nodes = [];
  function loop(filters) {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = context.createGain();
    gain.gain.value = 0;
    let last = source;
    const made = filters.map(([type, frequency, q]) => {
      const f = context.createBiquadFilter();
      f.type = type; f.frequency.value = frequency; if (q != null) f.Q.value = q;
      last.connect(f); last = f;
      return f;
    });
    last.connect(gain);
    gain.connect(master);
    source.start?.(0);
    nodes.push(source, gain, ...made);
    return { source, gain, filters: made };
  }
  const rain = loop([['highpass', 1400, 0.5], ['lowpass', 9000, 0.5]]);
  const patter = loop([['bandpass', 3200, 0.7]]);
  const wind = loop([['lowpass', 300, 0.9]]);
  const snowHush = loop([['bandpass', 5200, 0.4]]);
  const pending = new Set();
  let disposed = false, unsubscribe = null;

  const set = (param, value, time = 0.25) => {
    if (param.setTargetAtTime) param.setTargetAtTime(value, context.currentTime, time); else param.value = value;
  };

  function thunder({ intensity = 1, distanceM = 2000 } = {}) {
    if (disposed || !weather.budget.audio) return;
    const near = Math.max(0, 1 - distanceM / 6000);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate && (source.playbackRate.value = 0.5 + 0.25 * rand());
    const low = context.createBiquadFilter();
    low.type = 'lowpass'; low.frequency.value = 180 + 500 * near;
    const gain = context.createGain();
    const t = context.currentTime, peak = Math.min(1, 0.25 + 0.75 * intensity * (0.4 + near)) * 1.2;
    const roll = 2.2 + 3.5 * (1 - near) + 1.5 * rand();
    gain.gain.setValueAtTime?.(0.0001, t);
    gain.gain.linearRampToValueAtTime?.(peak, t + 0.12 + 0.3 * (1 - near));
    gain.gain.exponentialRampToValueAtTime?.(0.001, t + roll);
    source.connect(low); low.connect(gain); gain.connect(master);
    source.start?.(t);
    source.stop?.(t + roll + 0.1);
    pending.add(source);
    source.onended = () => { pending.delete(source); source.disconnect?.(); low.disconnect?.(); gain.disconnect?.(); };
  }

  if (typeof on === 'function') unsubscribe = on('weather:thunder', thunder);

  return {
    thunder,
    update() {
      if (disposed) return;
      const enabled = weather.budget.audio;
      const r = enabled ? weather.rainIntensity : 0, sn = enabled ? weather.snowIntensity : 0;
      set(rain.gain.gain, Math.pow(r, 0.9) * 0.42);
      set(patter.gain.gain, Math.pow(r, 1.4) * 0.3);
      set(snowHush.gain.gain, Math.pow(sn, 1.2) * 0.05);
      const w = enabled ? Math.min(1, weather.windSpeed / 14) : 0;
      set(wind.gain.gain, Math.pow(w, 1.3) * 0.5, 0.5);
      set(wind.filters[0].frequency, 160 + w * 700 + weather.gust * 300, 0.5);
    },
    setVolume(value) { set(master.gain, value, 0.1); },
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe?.();
      for (const node of nodes) { try { node.stop?.(); } catch {} node.disconnect?.(); }
      for (const source of pending) { try { source.stop?.(); } catch {} }
      pending.clear();
      master.disconnect?.();
    },
  };
}
