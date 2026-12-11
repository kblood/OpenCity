// Procedural low-poly city birds (pigeon, gull) for instanced drawing. Pure data: no three.js, so a test can measure
// it and any renderer can upload it. Original geometry built from published body proportions (feral rock dove: body
// 0.29-0.37 m, span 0.62-0.72 m; herring gull: 0.55-0.67 m, span 1.25-1.55 m), released CC0 with this code (MIT).
//
// Model space: metres, +Z forward, +Y up, the bird's left wing on +X; the feet stand on y = 0.
// Per vertex:
//   position  the spread pose (wings out level)
//   fold      where the vertex goes with the wings folded on the back (head, body, tail and legs: the same point)
//   part      x: 0 body, 1 head, 2 wing, 3 leg, 4 tail; y: side (-1 right, +1 left); z: span 0 shoulder .. 1 tip;
//             w: how far a leg tucks up into the belly in flight (m), 0 elsewhere
//   pivot     what the part turns about: the wing's shoulder, the neck for the head, the origin otherwise
//   color     sRGB 0..1 (the renderer decides the colour space)
//
// detail 'near' ≈ 300 triangles, 'far' ≈ 80.

const hex = h => { const n = parseInt(h.slice(1), 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/** Species looks: dimensions (pigeon units scaled by `scale`), colours and wing planform. */
export const BIRD_LOOKS = Object.freeze({
  pigeon: {
    scale: [1, 1, 1], // x, y, z multipliers of the pigeon body rings
    head: { r: 0.028, at: [0, 0.212, 0.112], flat: 1 },
    beak: { length: 0.02, base: 0.007, colour: '#3b3638', cere: '#dcd8cf' },
    legs: { height: 0.06, colour: '#c0564c' },
    tail: { length: 0.1, width: [0.045, 0.075], band: '#2a2c31', colour: '#7a8391' },
    // planform of the left wing, x out from the shoulder, z fore/aft: leading edge, trailing edge
    wing: { shoulder: [0.032, 0.168, 0.035], lead: [[0.032, 0.058], [0.15, 0.064], [0.33, -0.012]], trail: [[0.032, -0.06], [0.15, -0.078], [0.285, -0.058]],
      fold: { back: 0.23, out: 0.054, drop: 0.03 } },
    colours: {
      back: '#98a1b0', belly: '#828a98', rump: '#a7afbc', head: '#5d6573', neckA: '#4f8064', neckB: '#7a5a88',
      coverts: '#a6aebb', bar: '#24262b', secondaries: '#8e96a3', primaries: '#4b5059', tip: '#2f3238',
    },
  },
  gull: {
    scale: [1.45, 1.45, 1.95],
    head: { r: 0.045, at: [0, 0.405, 0.225], flat: 0.88 },
    beak: { length: 0.058, base: 0.011, colour: '#e8c43c', spot: '#c4402e', cere: '#e8c43c' },
    legs: { height: 0.1, colour: '#d8a69c' },
    tail: { length: 0.15, width: [0.07, 0.11], band: '#f3f3ef', colour: '#f3f3ef' },
    wing: { shoulder: [0.06, 0.315, 0.06], lead: [[0.06, 0.1], [0.3, 0.085], [0.68, -0.03]], trail: [[0.06, -0.1], [0.3, -0.13], [0.6, -0.09]],
      fold: { back: 0.52, out: 0.085, drop: 0.035 } },
    colours: {
      back: '#a2acb5', belly: '#f2f2ee', rump: '#f2f2ee', head: '#f4f4f0', neckA: '#f2f2ee', neckB: '#f2f2ee',
      coverts: '#a2acb5', bar: '#a2acb5', secondaries: '#9aa4ad', primaries: '#1f2024', tip: '#f0f0ea',
    },
  },
});

// Body rings of the pigeon template (z, half-width, half-height, centre y), tail to neck.
const RINGS = [
  [-0.135, 0.012, 0.009, 0.135], [-0.1, 0.04, 0.035, 0.13], [-0.05, 0.058, 0.055, 0.124], [0, 0.064, 0.065, 0.124],
  [0.045, 0.06, 0.066, 0.134], [0.08, 0.045, 0.05, 0.155], [0.1, 0.028, 0.031, 0.184], [0.112, 0.02, 0.02, 0.2],
];

export function buildBirdMesh(kind = 'pigeon', { detail = 'near' } = {}) {
  const look = BIRD_LOOKS[kind];
  if (!look) throw new Error(`Unknown bird look: ${kind}`);
  const near = detail !== 'far';
  const C = Object.fromEntries(Object.entries(look.colours).map(([k, v]) => [k, hex(v)]));
  const [kx, ky, kz] = look.scale;
  const position = [], fold = [], part = [], color = [], pivot = [];
  const shoulderAt = look.wing.shoulder, neckAt = [look.head.at[0], look.head.at[1] - look.head.r * 0.9, look.head.at[2] - look.head.r * 0.6];
  const pivotOf = q => q[0] === 2 ? [q[1] * shoulderAt[0], shoulderAt[1], shoulderAt[2]] : q[0] === 1 ? neckAt : [0, 0, 0];
  const tri = (a, b, c, p, ca, cb = ca, cc = ca, fa = a, fb = b, fc = c) => {
    position.push(...a, ...b, ...c);
    fold.push(...fa, ...fb, ...fc);
    part.push(...p[0], ...p[1], ...p[2]);
    pivot.push(...pivotOf(p[0]), ...pivotOf(p[1]), ...pivotOf(p[2]));
    color.push(...ca, ...cb, ...cc);
  };
  const P = (id, side = 0, span = 0) => [id, side, span, 0];

  // ---------------------------------------------------------------------------------------------- body (lathe)
  const seg = near ? 10 : 6;
  const rings = (near ? RINGS : [RINGS[0], RINGS[2], RINGS[4], RINGS[6], RINGS[7]]).map(([z, rx, ry, yc]) => [z * kz, rx * kx, ry * ky, yc * ky]);
  const ringPoint = (r, k) => {
    const [z, rx, ry, yc] = rings[r];
    const a = k / seg * Math.PI * 2; // 0 = top
    return [Math.sin(a) * rx, yc + Math.cos(a) * ry, z];
  };
  const bodyColour = (p, r) => {
    const t = r / (rings.length - 1);
    const up = (p[1] - rings[r][3]) / Math.max(1e-6, rings[r][2]); // -1 belly .. 1 back
    let c = up > -0.2 ? mix(C.back, C.rump, Math.max(0, 0.4 - t)) : mix(C.belly, C.back, (up + 1) / 0.8);
    // the iridescent neck: green on the sides, purple at the front, over the last rings
    if (t > 0.62) {
      const side = Math.min(1, Math.abs(p[0]) / Math.max(1e-6, rings[r][1]));
      c = mix(c, mix(C.neckB, C.neckA, side), Math.min(1, (t - 0.62) / 0.25));
    }
    return c;
  };
  for (let r = 0; r < rings.length - 1; r++) {
    for (let k = 0; k < seg; k++) {
      const a = ringPoint(r, k), b = ringPoint(r, k + 1), c = ringPoint(r + 1, k + 1), d = ringPoint(r + 1, k);
      tri(a, c, b, [P(0), P(0), P(0)], bodyColour(a, r), bodyColour(c, r + 1), bodyColour(b, r));
      tri(a, d, c, [P(0), P(0), P(0)], bodyColour(a, r), bodyColour(d, r + 1), bodyColour(c, r + 1));
    }
  }
  // tail-end cap
  const tailCentre = [0, rings[0][3], rings[0][0] - 0.004 * kz];
  for (let k = 0; k < seg; k++) {
    const a = ringPoint(0, k), b = ringPoint(0, k + 1);
    tri(tailCentre, a, b, [P(0), P(0), P(0)], C.rump);
  }

  // ---------------------------------------------------------------------------------------------- head (pivots on the neck)
  const { r: hr, at, flat } = look.head;
  const hu = near ? 8 : 5, hv = near ? 5 : 3;
  const headPoint = (i, j) => {
    const v = j / hv * Math.PI, u = i / hu * Math.PI * 2;
    // a little longer than high, flatter crown for the gull
    return [at[0] + Math.sin(v) * Math.sin(u) * hr * 0.92, at[1] + Math.cos(v) * hr * flat, at[2] + Math.sin(v) * Math.cos(u) * hr * 1.12];
  };
  const headColour = p => {
    const below = p[1] < at[1] - hr * 0.35 && kind === 'pigeon';
    return below ? mix(C.head, C.neckB, 0.5) : C.head;
  };
  const H = [P(1), P(1), P(1)];
  for (let j = 0; j < hv; j++) for (let i = 0; i < hu; i++) {
    const a = headPoint(i, j), b = headPoint(i + 1, j), c = headPoint(i + 1, j + 1), d = headPoint(i, j + 1);
    if (j > 0) tri(a, b, c, H, headColour(a), headColour(b), headColour(c));
    if (j < hv - 1) tri(a, c, d, H, headColour(a), headColour(c), headColour(d));
  }
  // eyes: a dark fleck each side (near only)
  if (near) for (const s of [-1, 1]) {
    const e = [at[0] + s * hr * 0.86, at[1] + hr * 0.25, at[2] + hr * 0.35];
    const eye = kind === 'gull' ? hex('#e9d36a') : hex('#d8792c');
    tri([e[0], e[1] + hr * 0.18, e[2]], [e[0], e[1] - hr * 0.12, e[2] + hr * 0.2], [e[0], e[1] - hr * 0.12, e[2] - hr * 0.2], H, eye);
  }
  // beak: a four-sided cone with the cere at its base (a red gonys spot on the gull)
  const { length: bl, base: bb } = look.beak;
  const tip = [0, at[1] - hr * 0.15 - bl * 0.18, at[2] + hr * 1.05 + bl];
  const root = [0, at[1] - hr * 0.12, at[2] + hr * 0.95];
  const quad = [[bb, 0], [0, bb * 0.8], [-bb, 0], [0, -bb * 0.8]].map(([x, y]) => [root[0] + x, root[1] + y, root[2]]);
  for (let k = 0; k < 4; k++) {
    const a = quad[k], b = quad[(k + 1) % 4];
    const c = k === 3 && look.beak.spot ? hex(look.beak.spot) : hex(look.beak.colour);
    tri(a, b, tip, H, hex(look.beak.cere), hex(look.beak.cere), c);
  }

  // ---------------------------------------------------------------------------------------------- tail fan
  const tl = look.tail.length, [tw0, tw1] = look.tail.width;
  const tz0 = rings[0][0] + 0.015 * kz, ty = rings[0][3] + 0.004;
  const t0l = [tw0 / 2, ty, tz0], t0r = [-tw0 / 2, ty, tz0];
  const tm = 0.75;
  const t1l = [tw1 / 2 * (0.6 + 0.4 * tm), ty - tl * 0.12 * tm, tz0 - tl * tm], t1r = [-t1l[0], t1l[1], t1l[2]];
  const t2l = [tw1 / 2, ty - tl * 0.12, tz0 - tl], t2r = [-tw1 / 2, ty - tl * 0.12, tz0 - tl];
  const T = [P(4), P(4), P(4)], tc = hex(look.tail.colour), band = hex(look.tail.band);
  tri(t0l, t0r, t1r, T, tc); tri(t0l, t1r, t1l, T, tc);
  tri(t1l, t1r, t2r, T, band); tri(t1l, t2r, t2l, T, band);

  // ---------------------------------------------------------------------------------------------- legs (tucked in flight)
  const lh = look.legs.height, lc = hex(look.legs.colour);
  for (const s of [-1, 1]) {
    const x = s * 0.018 * kx, z = 0.01 * kz, w = 0.005 * kx;
    const topY = lh + 0.01, tuck = [3, s, 0, lh * 0.8], L = [tuck, tuck, tuck];
    const a = [x - w, topY, z], b = [x + w, topY, z], c = [x + w, 0, z + 0.004], d = [x - w, 0, z + 0.004];
    tri(a, b, c, L, lc); tri(a, c, d, L, lc);
    // toes: a small forward triangle on the ground
    if (near) tri([x - w * 2.2, 0.001, z], [x + w * 2.2, 0.001, z], [x, 0.001, z + 0.03 * kz], L, lc);
  }

  // ---------------------------------------------------------------------------------------------- wings
  const { shoulder, lead, trail, fold: wf } = look.wing;
  const tipX = lead[2][0];
  const span = x => (x - shoulder[0]) / (tipX - shoulder[0]);
  // a wing point (x, z) of the left wing; side -1 mirrors it. The folded pose lays the wing along the back: span runs
  // backwards, chord becomes a little height, the tips cross over the tail.
  const wingVertex = (x, z, side) => {
    const u = span(x);
    const zl = u < 0.5 ? lead[0][1] + (lead[1][1] - lead[0][1]) * u / 0.5 : lead[1][1] + (lead[2][1] - lead[1][1]) * (u - 0.5) / 0.5;
    const chord = zl - z; // 0 at the leading edge
    const spread = [side * x, shoulder[1] + (near ? 0.004 * Math.sin(u * Math.PI) : 0), z];
    const folded = [side * (wf.out - 0.022 * u * (wf.out / 0.054) + chord * 0.08), shoulder[1] + 0.006 - wf.drop * u - chord * 0.12,
      shoulder[2] - wf.back * u - chord * 0.35];
    return { spread, folded, u };
  };
  const strip = (side, x0, x1, zs0, zs1, colours) => {
    // quads between the chord stations zs0[i] (at x0) and zs1[i] (at x1), one colour per band
    for (let i = 0; i < zs0.length - 1; i++) {
      const a = wingVertex(x0, zs0[i], side), b = wingVertex(x1, zs1[i], side), c = wingVertex(x1, zs1[i + 1], side), d = wingVertex(x0, zs0[i + 1], side);
      const pa = P(2, side, a.u), pb = P(2, side, b.u), pc = P(2, side, c.u), pd = P(2, side, d.u);
      const col = colours[i];
      tri(a.spread, b.spread, c.spread, [pa, pb, pc], col, col, col, a.folded, b.folded, c.folded);
      tri(a.spread, c.spread, d.spread, [pa, pc, pd], col, col, col, a.folded, c.folded, d.folded);
    }
  };
  const chordStations = (zLead, zTrail, cuts) => cuts.map(t => zLead + (zTrail - zLead) * t);
  for (const side of [-1, 1]) {
    // inner wing: coverts, then (pigeon) the two black bars across the secondaries
    const cuts = near ? [0, 0.42, 0.52, 0.64, 0.74, 1] : [0, 1];
    const inner = near ? [C.coverts, C.bar, C.secondaries, C.bar, C.secondaries] : [C.coverts];
    strip(side, lead[0][0], lead[1][0], chordStations(lead[0][1], trail[0][1], cuts), chordStations(lead[1][1], trail[1][1], cuts), inner);
    // outer wing (the hand): grey into dark primaries; a white mirror near the gull's tip
    // the leading edge where the trailing edge's last station stands
    const zl = lead[1][1] + (lead[2][1] - lead[1][1]) * (trail[2][0] - lead[1][0]) / (tipX - lead[1][0]);
    const outerCuts = near ? [0, 0.5, 1] : [0, 1];
    const outer = near ? [C.coverts, C.primaries] : [C.primaries];
    strip(side, lead[1][0], trail[2][0], chordStations(lead[1][1], trail[1][1], outerCuts), chordStations(zl, trail[2][1], outerCuts), outer);
    // the tip triangle
    const a = wingVertex(trail[2][0], zl, side), b = wingVertex(tipX, lead[2][1], side), c = wingVertex(trail[2][0], trail[2][1], side);
    const tipColour = kind === 'gull' && near ? C.tip : C.primaries;
    tri(a.spread, b.spread, c.spread, [P(2, side, a.u), P(2, side, b.u), P(2, side, c.u)], C.primaries, tipColour, C.primaries, a.folded, b.folded, c.folded);
  }

  const triangles = position.length / 9;
  return {
    kind, detail, triangles,
    position: new Float32Array(position), fold: new Float32Array(fold), pivot: new Float32Array(pivot), part: new Float32Array(part), color: new Float32Array(color),
    shoulder: [...shoulderAt], neck: neckAt,
    length: (rings.at(-1)[0] - rings[0][0]) + look.tail.length + look.head.r * 2 + look.beak.length,
    span: tipX * 2,
  };
}
