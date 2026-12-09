import clips from './scanner-samples.json' with { type: 'json' };

const prefix = 'scanner_';
const rate = 16000, bytesPerSecond = rate * 2;
export const scannerSounds = Object.fromEntries(Object.keys(clips).map(word => [prefix + word, { variants: 1, gain: 1, gap: 0 }]));

export function scannerBank() {
  let bank;
  return async key => {
    const [offset, size] = clips[key.slice(prefix.length)];
    bank ??= fetch(new URL('audio/scanner.pcm', document.baseURI)).then(response => {
      if (!response.ok) throw new Error(`Police scanner audio HTTP ${response.status}`);
      return response.arrayBuffer();
    });
    const audio = new ArrayBuffer(44 + size);
    const header = new DataView(audio);
    const tag = (at, value) => header.setUint32(at, value);
    const short = (at, value) => header.setUint16(at, value, true);
    const word = (at, value) => header.setUint32(at, value, true);
    tag(0, 0x52494646); word(4, audio.byteLength - 8); tag(8, 0x57415645); tag(12, 0x666d7420);
    word(16, 16); short(20, 1); short(22, 1); word(24, rate); word(28, bytesPerSecond);
    short(32, 2); short(34, 16); tag(36, 0x64617461); word(40, size);
    new Uint8Array(audio, 44).set(new Uint8Array(await bank, offset, size));
    return audio;
  };
}

export function createScanner(audio, host) {
  let timer, busyUntil = -Infinity, generation = 0;
  const options = { bus: 'voice', gain: .74, priority: 8 };

  async function transmit(words, urgent = false) {
    const now = performance.now();
    if (!audio.audible() || !urgent && now < busyUntil) return;
    clearTimeout(timer);
    const active = ++generation;
    const keys = words.map(word => prefix + word);
    busyUntil = now + 3800;
    const loaded = await audio.preload(keys);
    if (active !== generation || !audio.audible()) return;
    audio.play('scanner-static', options);
    if (loaded !== keys.length) return;
    function speak(i) {
      if (active !== generation) return;
      audio.play(keys[i], options);
      if (i + 1 < words.length) timer = setTimeout(speak, clips[words[i]][1] / bytesPerSecond * 1000 + 34, i + 1);
    }
    timer = setTimeout(speak, 95, 0);
  }

  const offs = [
    host.on('wanted:description', ({ description, heading }) => {
      if (!description || !clips[description.modelId]) return;
      const words = ['suspect', description.color, description.modelId];
      if (heading !== undefined) {
        const quadrant = ((Math.round(heading * 2 / Math.PI) % 4) + 4) % 4;
        words.push('heading', ['south', 'east', 'north', 'west'][quadrant]);
      }
      transmit(words, true);
    }),
    host.on('wanted:description-match', ({ changed }) => { if (changed) transmit(['lost']); }),
    host.on('police:spike-strip', () => transmit(['spikes'])),
    host.on('police:airborne', () => transmit(['airborne'])),
    host.on('police:dispatched', ({ heavy }) => { if (heavy) transmit(['heavy']); }),
  ];
  return () => { generation++; clearTimeout(timer); for (const off of offs) off(); };
}
