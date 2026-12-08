import { recipes } from './recipes.js';

// Integer cycle counts keep the periodic buffers continuous at the loop point.
const loops = {
  engine: [1, t => Math.sin(2*Math.PI*30*t) + .55*Math.sin(2*Math.PI*60*t) + .36*Math.cos(2*Math.PI*120*t)],
  truck: [1, t => Math.sin(2*Math.PI*20*t) + .65*Math.cos(2*Math.PI*40*t) + .35*Math.sin(2*Math.PI*100*t)],
  skid: [1, (t, noise) => .45*noise + .42*Math.sin(2*Math.PI*890*t + Math.sin(2*Math.PI*27*t))],
  rain: [3, (t, noise) => noise * (.8 + .12 * Math.sin(2 * Math.PI * 7 * t))],
  wind: [2, (t, noise) => (.5 + .32*Math.sin(Math.PI*t))*noise],
  rumble: [2, (t, noise) => .4*noise + .24*Math.sin(2*Math.PI*48*t) + .17*Math.sin(2*Math.PI*51*t)],
  // A hydrant's jet: bright, steady hiss with a slow throb.
  spray: [2, (t, noise) => noise * (.82 + .1 * Math.sin(2 * Math.PI * 3 * t) + .06 * Math.sin(2 * Math.PI * 11 * t))],
  pursuit: [1, t => Math.sin(2*Math.PI*640*t) + .32*Math.sin(2*Math.PI*1280*t)],
};

export const generated = [...Object.keys(recipes), ...Object.keys(loops)];

export function renderCue(key) {
  const hz = 24000;
  const loop = loops[key], layers = recipes[key];
  const duration = loop?.[0] ?? Math.max(...layers.map(([length,,,, delay]) => length + delay));
  const count = Math.ceil(hz * duration), pcm = new Float32Array(count);
  let seed = 617;
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  };
  if (loop) {
    let smooth = 0;
    for (let i = 0; i < count; i++) {
      smooth += (noise() - smooth) * (key === 'rain' ? .72 : key === 'skid' ? .26 : key === 'spray' ? .55 : .018);
      const seam = Math.min(1, i / 96, (count - 1 - i) / 96);
      pcm[i] = loop[1](i / hz, smooth * seam) * .46;
    }
  } else for (const [length, frequency, level, noisy, delay, filter] of layers) {
    let phase = 0, smooth = 0;
    const start = Math.round(delay * hz);
    for (let i = 0; i < length * hz && start + i < count; i++) {
      const t = i / hz, progress = t / length;
      const pitch = frequency * (key === 'honk' ? 1 : 1 - .52 * progress);
      phase += pitch / hz;
      const white = noise();
      smooth += (white - smooth) * Math.min(.95, 1 - Math.exp(-2 * Math.PI * frequency / hz));
      const sample = noisy ? filter === 'lowpass' ? smooth : white - smooth :
        2 / Math.PI * Math.asin(Math.sin(2 * Math.PI * phase));
      pcm[start + i] += sample * level * Math.min(1, t * 850) * (1 - progress)**2;
    }
  }
  const bytes = new ArrayBuffer(44 + count * 2), wav = new DataView(bytes);
  const tag = (offset, value) => [...value].forEach((letter, i) => wav.setUint8(offset + i, letter.charCodeAt(0)));
  tag(0, 'RIFF'); wav.setUint32(4, bytes.byteLength - 8, true);
  tag(8, 'WAVE'); tag(12, 'fmt '); wav.setUint32(16, 16, true);
  wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
  wav.setUint32(24, hz, true); wav.setUint32(28, hz * 2, true);
  wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
  tag(36, 'data'); wav.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) wav.setInt16(44 + i * 2, Math.tanh(pcm[i]) * 32767, true);
  return bytes;
}
