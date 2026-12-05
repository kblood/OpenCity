// GameSystems anim-graph extension: motion warping as an offset curve. Each key says "at time t the clip's authored root
// must be moved by (dx, dy, dz, dyaw) so its marker lands on the runtime anchor". Between keys the offset eases with a
// smoothstep that starts at the key's `from` time (the warp window), so a correction is spread over the steps leading
// up to a contact instead of sliding the character at the contact. Before the first key: the first key's offset; after
// the last: the last. Allocation-free evaluation.
import { smooth01 } from './math.js';

export const WARP_STRIDE = 6; // t, from, dx, dy, dz, dyaw

export function createWarp(maxKeys = 16) {
  const k = new Float32Array(maxKeys * WARP_STRIDE);
  let n = 0;
  return {
    get count() { return n; },
    clear() { n = 0; },
    /** Add a key; keys must be added in time order. from = start of the ease into this key (default: previous key's t). */
    add(t, dx, dy, dz, dyaw = 0, from = null) {
      if (n >= maxKeys) throw new Error('warp: too many keys');
      const o = n * WARP_STRIDE, prevT = n ? k[o - WARP_STRIDE] : t;
      k[o] = t; k[o + 1] = from == null ? prevT : Math.max(prevT, Math.min(t, from));
      k[o + 2] = dx; k[o + 3] = dy; k[o + 4] = dz; k[o + 5] = dyaw;
      n++;
    },
    key(i) { return k.subarray(i * WARP_STRIDE, (i + 1) * WARP_STRIDE); },
    /** Offset at time t into out[0..3] = dx, dy, dz, dyaw. */
    sample(t, out) {
      if (!n) { out[0] = out[1] = out[2] = out[3] = 0; return out; }
      if (t <= k[0] || n === 1) { for (let c = 0; c < 4; c++) out[c] = k[2 + c]; return out; }
      let i = 1;
      while (i < n - 1 && t > k[i * WARP_STRIDE]) i++;
      const a = (i - 1) * WARP_STRIDE, b = i * WARP_STRIDE;
      if (t >= k[b]) { for (let c = 0; c < 4; c++) out[c] = k[b + 2 + c]; return out; }
      const from = k[b + 1], to = k[b];
      const u = to > from ? smooth01((t - from) / (to - from)) : 1;
      for (let c = 0; c < 4; c++) out[c] = k[a + 2 + c] + (k[b + 2 + c] - k[a + 2 + c]) * u;
      return out;
    },
  };
}
