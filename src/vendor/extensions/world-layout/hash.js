// Stable hashing for content ids, manifests and per-tile seeds. No floats go into a seed: callers pass integer tile
// indices and string ids, so a seed never depends on float rounding, the render origin or the platform.

/** 32-bit FNV-1a over a string's UTF-16 code units, continuing from `h`. */
export function fnv1a(str, h = 0x811c9dc5) {
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Final avalanche (murmur3 fmix32). */
export function mix32(h) {
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Combine integers and strings into one 32-bit hash. */
export function hashParts(...parts) {
  let h = 0x811c9dc5;
  for (const p of parts) {
    if (typeof p === 'number') {
      if (!Number.isInteger(p)) throw new TypeError(`hashParts: ${p} is not an integer (seeds take tile indices, not positions)`);
      h = mix32(((h ^ (p | 0)) + 0x9e3779b9) | 0);
    } else h = fnv1a(`\u0001${p}`, h);
  }
  return mix32(h);
}

/**
 * Seed of one generator stage on one tile. Seeds are per section, so editing or adding a section can never change
 * what another section generates.
 */
export function tileSeed(worldSeed, sectionId, tileX, tileZ, stage) {
  return hashParts(worldSeed, sectionId, tileX, tileZ, stage);
}

/** JSON with object keys sorted, so equal content always hashes equally. */
export function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 64-bit content hash (two independent FNV lanes) as 16 hex digits. */
export function contentHash(value) {
  const s = typeof value === 'string' ? value : stableStringify(value);
  const a = mix32(fnv1a(s)), b = mix32(fnv1a(s, 0x9747b28c));
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}
