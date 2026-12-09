// Per-instance facade parameters: four vec4 attributes on an instanced batch, so a whole city of facades stays in the
// batches it already has (0 extra draw calls). Engine-free; the shader (shader.js) reads exactly this layout.
//
//   facadeA = layer + 1 (0 = no facade: the instance keeps plain shading), scheme, seed (0..1), flags
//   facadeB = bay width, storey height, ground-storey height, parapet height              (metres)
//             pane scheme: room width, room height, sill offset of the pane in the room, room depth
//   facadeC = window width, window sill, window head (both above the storey floor), lit share at night (0..1)
//   facadeD = room kind + 1 (0 = opaque glass), roof layer + 1, wear (0..1), trim tint (0 = wall colour, 1 = white)
import { LAYER, ROOM_KIND, SCHEMES } from './materials.js';

export const ATTRIBUTES = Object.freeze(['facadeA', 'facadeB', 'facadeC', 'facadeD']);
export const STRIDE = 16;

/**
 * Bits of facadeA.w. Street faces get the retail ground floor and the doors; worldUV maps the texture in world space;
 * blankStreet leaves the street faces without grid windows (the host models that face's openings itself).
 * Pane scheme only: openPlan makes the panes of a wall look into one row of wide rooms laid out along the wall in world
 * space (an open-plan office floor seen through a run of glass), not a room per pane; tinted is solar-tinted
 * commercial glass (darker rooms, a stronger, cooler reflection).
 */
export const FLAGS = Object.freeze({
  streetPX: 1, streetNX: 2, streetPZ: 4, streetNZ: 8, retail: 16, worldUV: 32, frameMetal: 64, awningStripes: 128, blankStreet: 256,
  openPlan: 512, tinted: 1024,
});
/** Street-face bits for a box face whose outward normal is (nx, nz) in box space. */
export const streetBit = (nx, nz) => (nx > 0.5 ? FLAGS.streetPX : nx < -0.5 ? FLAGS.streetNX : nz > 0.5 ? FLAGS.streetPZ : nz < -0.5 ? FLAGS.streetNZ : 0);

const number = (value, name, min = 0, max = Infinity) => {
  if (!Number.isFinite(value) || value < min || value > max) throw new RangeError(`facade ${name} must be a number in [${min}, ${max}], got ${value}`);
  return value;
};

/**
 * A facade description with every default filled in. Units are metres.
 * @param {object} spec
 * @param {string} [spec.layer] wall layer id (materials.js LAYERS)
 * @param {string} [spec.scheme] window scheme (materials.js SCHEMES)
 * @param {{width?: number, sill?: number, head?: number}} [spec.window] window size within a storey
 * @param {string|null} [spec.room] room-card kind behind the glass (null = opaque)
 * @param {string|null} [spec.roof] roof layer for the top face (null = the wall layer)
 */
export function facadeSpec({
  layer = 'stucco', scheme = 'punched', seed = 0, flags = 0, bay = 3.6, storey = 3.1, ground = 4.2, parapet = 0.9,
  window = {}, lit = 0.35, room = 'apartment', roof = 'membrane', wear = 0.5, trim = 0.85,
} = {}) {
  if (!(layer in LAYER)) throw new RangeError(`unknown facade layer ${layer}`);
  if (!(scheme in SCHEMES)) throw new RangeError(`unknown facade scheme ${scheme}`);
  if (room !== null && !(room in ROOM_KIND)) throw new RangeError(`unknown room kind ${room}`);
  if (roof !== null && !(roof in LAYER)) throw new RangeError(`unknown roof layer ${roof}`);
  const win = { width: 1.5, sill: 0.9, head: 2.4, ...window };
  return {
    layer, scheme, seed: number(seed % 1, 'seed', 0, 1), flags: number(flags, 'flags', 0, 0xffff) | 0,
    bay: number(bay, 'bay', 0.5, 40), storey: number(storey, 'storey', 1, 12), ground: number(ground, 'ground', 0, 12),
    parapet: number(parapet, 'parapet', 0, 12),
    window: { width: number(win.width, 'window.width', 0, 40), sill: number(win.sill, 'window.sill', 0, 12),
      head: number(win.head, 'window.head', 0, 12) },
    lit: number(lit, 'lit', 0, 1), room, roof, wear: number(wear, 'wear', 0, 1), trim: number(trim, 'trim', 0, 1),
  };
}

/** Writes one instance's 16 floats at `offset` (an instance index times STRIDE) of a Float32Array. */
export function packFacade(out, offset, spec) {
  if (!spec) { out.fill(0, offset, offset + STRIDE); return out; }
  const s = spec.window ? spec : facadeSpec(spec);
  out[offset] = LAYER[s.layer] + 1;
  out[offset + 1] = SCHEMES[s.scheme];
  out[offset + 2] = s.seed;
  out[offset + 3] = s.flags;
  out[offset + 4] = s.bay;
  out[offset + 5] = s.storey;
  out[offset + 6] = s.ground;
  out[offset + 7] = s.parapet;
  out[offset + 8] = s.window.width;
  out[offset + 9] = s.window.sill;
  out[offset + 10] = s.window.head;
  out[offset + 11] = s.lit;
  out[offset + 12] = s.room === null ? 0 : ROOM_KIND[s.room] + 1;
  out[offset + 13] = s.roof === null ? 0 : LAYER[s.roof] + 1;
  out[offset + 14] = s.wear;
  out[offset + 15] = s.trim;
  return out;
}

/** Splits a packed Float32Array (count x 16) into the four vec4 arrays the attributes take. */
export function splitPacked(packed) {
  const count = packed.length / STRIDE;
  const parts = ATTRIBUTES.map(() => new Float32Array(count * 4));
  for (let i = 0; i < count; i++) for (let a = 0; a < 4; a++) parts[a].set(packed.subarray(i * STRIDE + a * 4, i * STRIDE + a * 4 + 4), i * 4);
  return Object.fromEntries(ATTRIBUTES.map((name, a) => [name, parts[a]]));
}

/**
 * The window grid the shader draws on one wall: whole bays and whole storeys only, never a cut-off window.
 * Mirrors fcGrid() in shader.js (tests keep the two in step).
 */
export function fitGrid(length, height, { bay, storey, ground, parapet }) {
  const edge = Math.min(0.6, length * 0.08);
  const bays = Math.max(1, Math.floor((length - 2 * edge) / bay + 0.5));
  const bayWidth = (length - 2 * edge) / bays;
  const top = height - parapet;
  const storeys = Math.max(0, Math.floor((top - ground) / storey + 0.5));
  const storeyHeight = storeys > 0 ? (top - ground) / storeys : storey;
  return { edge, bays, bayWidth, storeys, storeyHeight, top };
}
