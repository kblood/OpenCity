// Facade spec builder (R7-3 writes it, R7-4's facade renderer reads it). A real-profile descriptor carries `facade`:
// per outer face, rows of bays with real window and door sizes, and the storey table, so a renderer can instance
// trim-sheet modules and interior-mapped windows without looking at the massing boxes. See README.md ("Facade spec").
//
// Conventions (lot space, metres, y up; placeDescriptor moves and turns them like every other point and yaw):
//  - a face has an `origin` [x, 0, z] (its LEFT end at the ground, seen from outside), a `yaw` (the outward direction:
//    yaw 0 faces +z, the street side) and a `length`. Its rightward axis is u = (cos yaw, 0, -sin yaw), so a bay
//    [from, to] lies from origin + u*from to origin + u*to, and the outward normal is n = (sin yaw, 0, cos yaw);
//  - a row is a band of storeys: `y0`..`y1` on the face, `storeys: [first, last + 1]`, and `repeat` copies of one storey
//    when the row stands for several identical floors (`storeys` then spans them, `y1 - y0` is ONE floor's height);
//  - bays cover the row from 0 to `length` without gaps (validateFacade checks it).
import { BAY_KINDS, FACADE_SPEC_SCHEMA, FACADE_STYLES, ROOM_CARDS } from './real-scale.js';

const round = v => Math.round(v * 1000) / 1000;

/** One bay of a row. `width` is resolved to `from`/`to` by `face`. Extra fields are the bay's own (see README). */
export function bay(kind, width, extra = {}) {
  if (!BAY_KINDS.includes(kind)) throw new RangeError(`Unknown bay kind ${kind}`);
  return { kind, width, ...extra };
}

/** A window bay: the structural module `width` with a window of `win` width inside it (centred), sill and head from the storey base. */
export function windowBay(width, { win = 1.2, sill = 0.9, head = 2.3, ...extra } = {}) {
  return bay('window', width, { glazing: { inset: Math.max(0, (width - win) / 2), sill, head }, ...extra });
}

/** `count` bays that share `length` equally, each made by `make(index, width)`; `count` is the nearest to length / target. */
export function evenBays(length, target, make) {
  const count = Math.max(1, Math.round(length / target)), width = length / count;
  return Array.from({ length: count }, (_, i) => make(i, width));
}

/** A row of a face. `repeat` > 1 means the same floor repeated (a typical storey). */
export function row(id, { y0, y1, storeys, repeat = 1 }, bays) {
  return { id, y0: round(y0), y1: round(y1), storeys, repeat, bays };
}

/** A face: its row bays get `from`/`to` along the face. The bay widths have to add up to `length` (to a millimetre). */
export function face(id, { origin, yaw = 0, length, height }, rows) {
  const out = rows.map(r => {
    let cursor = 0;
    const bays = r.bays.map(b => {
      const from = cursor, to = cursor + b.width;
      cursor = to;
      return { ...b, from: round(from), to: round(to), width: round(to - from) };
    });
    if (Math.abs(cursor - length) > 0.005) throw new RangeError(`Face ${id} row ${r.id}: bays add up to ${round(cursor)} m, face is ${round(length)} m`);
    return { ...r, bays };
  });
  return { id, origin: [round(origin[0]), 0, round(origin[1])], yaw, length: round(length), height: round(height), rows: out };
}

/** The four faces of an axis-aligned box [x0, x1] x [z0, z1], street (+z) first, then left, back, right as seen from outside. */
export function boxFaces(x0, x1, z0, z1) {
  const PI = Math.PI;
  return [
    { id: 'street', origin: [x0, z1], yaw: 0, length: x1 - x0 },
    { id: 'east', origin: [x1, z1], yaw: PI / 2, length: z1 - z0 },
    { id: 'back', origin: [x1, z0], yaw: PI, length: x1 - x0 },
    { id: 'west', origin: [x0, z0], yaw: -PI / 2, length: z1 - z0 },
  ];
}

/**
 * The facade spec. `storeys` is a list of { use, height } from the ground up (y comes out as the running sum). `faces`
 * are built with `face`. `style` is a trim-sheet row id (FACADE_STYLES), `palette` the wall, trim, accent and glass colours.
 * `trims` are the relief bands a renderer draws only near the camera: plinth, cornice, parapet, sill, band.
 */
export function facadeSpec({ style, palette, storeys, faces, trims = {}, roof = { kind: 'flat', parapet: 0.9 }, night = {}, notes = null }) {
  let y = 0;
  const table = storeys.map((s, index) => {
    const entry = { index, use: s.use, y: round(y), height: round(s.height) };
    y += s.height;
    return entry;
  });
  return { schema: FACADE_SPEC_SCHEMA, profile: 'real', style, palette, storeys: table, totalHeight: round(y), trims, roof, night, faces, notes };
}

/** Checks a spec: known styles and cards, contiguous bays, rows inside the face height, storeys that exist. Returns a list of problems. */
export function validateFacade(spec) {
  const problems = [];
  if (spec?.schema !== FACADE_SPEC_SCHEMA) return ['missing or wrong schema'];
  if (!FACADE_STYLES.includes(spec.style)) problems.push(`unknown style ${spec.style}`);
  if (!spec.storeys?.length) problems.push('no storeys');
  const top = spec.totalHeight;
  for (const f of spec.faces) {
    if (!(f.length > 0)) problems.push(`${f.id}: no length`);
    for (const r of f.rows) {
      if (r.y0 < -1e-6 || r.y1 > f.height + 1e-6) problems.push(`${f.id}/${r.id}: row outside the face`);
      if (r.storeys[0] < 0 || r.storeys[1] > spec.storeys.length || r.storeys[1] <= r.storeys[0]) problems.push(`${f.id}/${r.id}: bad storeys`);
      let cursor = 0;
      for (const b of r.bays) {
        if (Math.abs(b.from - cursor) > 0.006) problems.push(`${f.id}/${r.id}: gap before ${b.kind} at ${b.from}`);
        cursor = b.to;
        if (!BAY_KINDS.includes(b.kind)) problems.push(`${f.id}/${r.id}: unknown bay ${b.kind}`);
        if (b.card && !ROOM_CARDS.includes(b.card)) problems.push(`${f.id}/${r.id}: unknown card ${b.card}`);
      }
      if (Math.abs(cursor - f.length) > 0.006) problems.push(`${f.id}/${r.id}: bays end at ${cursor}, face is ${f.length}`);
    }
    if (f.height > top + 1e-6) problems.push(`${f.id}: face taller than the building`);
  }
  return problems;
}
