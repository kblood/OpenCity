// GameSystems character-cc extension: face regions of the CharacterCreator body (MakeHuman hm08 base mesh) for facial
// hair and makeup. Source of truth: GameSystems/extensions/character-cc.
// A region is a smooth weight per body vertex, computed once from the NEUTRAL base positions (the geometry's position
// attribute, before any morph), in metres, character frame: +x the character's left, +y up, +z forward. Selection by
// vertex identity means a region follows every slider and skinning, because shells copy the body's own morphs and
// weights (shell.js). Constants are measured on the hm08 neutral base (feet at y 0, head top at y 1.66).
// No three.js dependency: pure, testable in node.

const smooth = (edge0, edge1, x) => {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};
// Soft "inside" test: 1 when value is between lo and hi, fading over `fade` metres outside.
const band = (value, lo, hi, fade) => smooth(lo - fade, lo, value) * (1 - smooth(hi, hi + fade, value));
const mix = (a, b, t) => a + (b - a) * t;

// hm08 neutral landmarks (metres).
export const FACE = Object.freeze({
  mouth: { y: 1.4845, cornerX: 0.027 },
  upperLipTop: 1.4955, lowerLipBottom: 1.4715,
  noseBase: 1.5075, nostrilX: 0.019,
  chinBottom: 1.447, jawAngle: { y: 1.457, z: 0.042 },
  earFront: 0.064, earLobeY: 1.503,
  eyes: { x: 0.031, y: 1.5515, halfWidth: 0.0175 },
});

// Upper edge of the lips (y) at lateral offset |x|: the cupid's bow flattens towards the corners.
const lipTop = ax => mix(FACE.upperLipTop, FACE.mouth.y + 0.001, smooth(0.004, FACE.mouth.cornerX, ax));
const lipBottom = ax => mix(FACE.lowerLipBottom, FACE.mouth.y - 0.001, smooth(0.006, FACE.mouth.cornerX, ax));
// Lower edge of the nose (y) at |x|: subnasale in the middle, the nostril wings to the sides.
const noseBottom = ax => mix(FACE.noseBase, 1.5125, smooth(0.006, FACE.nostrilX, ax));

/** Lips (vermilion): the lipstick region. */
function lips([x, y, z]) {
  const ax = Math.abs(x);
  if (z < 0.1 || ax > FACE.mouth.cornerX + 0.004) return 0;
  return band(y, lipBottom(ax), lipTop(ax), 0.0012) * (1 - smooth(FACE.mouth.cornerX - 0.004, FACE.mouth.cornerX + 0.002, ax));
}

/** Upper lip between the lips and the nose: the moustache. */
function moustache([x, y, z], [, , nz]) {
  const ax = Math.abs(x);
  if (z < 0.095 || nz < 0.15) return 0;
  const top = noseBottom(ax) - 0.0012, bottom = lipTop(ax) + 0.0008;
  // Past the mouth corners the moustache turns down a little along the smile lines.
  const droop = smooth(FACE.mouth.cornerX - 0.002, FACE.mouth.cornerX + 0.006, ax);
  const inside = band(y, bottom - droop * 0.006, top, 0.0015);
  return inside * (1 - smooth(0.031, 0.037, ax));
}

/** Chin below the lower lip, down to the underside of the chin: the goatee / soul patch area. */
function chin([x, y, z]) {
  const ax = Math.abs(x);
  if (z < 0.075) return 0;
  const top = lipBottom(ax) - 0.0012;
  return band(y, FACE.chinBottom - 0.012, top, 0.002) * (1 - smooth(0.024, 0.034, ax));
}

/** Cheeks, jaw and sideburns: the beard sides, from in front of the ear down to the jaw line. */
function jaw([x, y, z], [nx, ny]) {
  const ax = Math.abs(x);
  if (y < 1.42 || y > 1.56 || z < 0.015) return 0;
  // Angle around the head from the front (0) to the side (about 1.3 at the sideburn).
  const u = Math.atan2(ax, Math.max(1e-4, z - 0.035));
  // Beard line: low near the mouth, rising across the cheek to the sideburn in front of the ear.
  const top = mix(FACE.mouth.y + 0.006, 1.545, smooth(0.28, 1.2, u));
  const above = 1 - smooth(top - 0.002, top + 0.004, y);
  // In front of the ear above the lobe, and in front of the jaw angle below it.
  const back = y > FACE.earLobeY ? FACE.earFront : mix(FACE.jawAngle.z - 0.01, FACE.earFront, smooth(FACE.jawAngle.y, FACE.earLobeY, y));
  const front = smooth(back - 0.002, back + 0.006, z);
  // Down to the jaw line and a little under it (the neck region carries the rest).
  const below = smooth(FACE.jawAngle.y - 0.012, FACE.jawAngle.y - 0.004, y + 0.012 * (1 - smooth(0.1, 0.9, u)));
  // Never on the ear itself (it sticks out sideways) or the lips and nose.
  const ear = smooth(0.074, 0.08, ax) * (1 - smooth(1.495, 1.5, y));
  const lateral = u > 0.25 ? 1 : 0.15 + 0.85 * smooth(0.12, 0.25, u);
  return Math.max(0, above * front * below * lateral * (1 - ear) * (1 - lips([x, y, z])) * (nx * Math.sign(x || 1) > -0.4 || ny < 0.5 ? 1 : 0));
}

/** Underside of the jaw and the upper throat: where a beard ends on the neck. */
function neck([x, y, z], [, ny, nz]) {
  const ax = Math.abs(x);
  if (z < 0.02) return 0;
  const jawLine = mix(FACE.jawAngle.y, FACE.chinBottom, smooth(0.04, 0.12, z));
  const throat = mix(1.437, 1.425, smooth(0.04, 0.1, z));
  const facing = smooth(-0.1, 0.3, nz - ny * 0.2) * (1 - smooth(0.7, 0.95, ny));
  return band(y, throat, jawLine + 0.004, 0.004) * smooth(FACE.jawAngle.z - 0.005, FACE.jawAngle.z + 0.01, z) *
    (1 - smooth(0.062, 0.07, ax)) * Math.max(facing, 0.4);
}

/** Upper eyelids up to the brow bone: eyeshadow. */
function lids([x, y, z]) {
  const ax = Math.abs(x), { eyes } = FACE;
  if (z < 0.085) return 0;
  // Strongest just above the lash line, fading towards the crease; a little wing past the outer corner.
  const dx = (ax - eyes.x - 0.002) / (eyes.halfWidth + 0.004), dy = (y - (eyes.y + 0.0035)) / 0.0062;
  const r = Math.hypot(dx, dy);
  return (1 - smooth(0.55, 1.0, r)) * smooth(eyes.y + 0.0005, eyes.y + 0.003, y) * (1 - smooth(eyes.y + 0.008, eyes.y + 0.0115, y));
}

/** Cheek apples below the outer eye: blush. */
function cheeks([x, y, z]) {
  const ax = Math.abs(x);
  if (z < 0.07) return 0;
  const r = Math.hypot((ax - 0.044) / 0.02, (y - 1.522) / 0.015);
  return 1 - smooth(0.2, 1.0, r);
}

export const REGIONS = Object.freeze({ lips, moustache, chin, jaw, neck, lids, cheeks });
export const MAKEUP_REGIONS = Object.freeze(['lips', 'lids', 'cheeks']);
export const BEARD_REGIONS = Object.freeze(['moustache', 'chin', 'jaw', 'neck']);

/**
 * Facial hair styles: region -> length factor (relative to `length`, metres at full weight), number of shell layers and
 * strand density (0..1). Stubble is one short dense layer; longer styles stack shells whose strands thin out outwards.
 */
export const FACIAL_HAIR = Object.freeze({
  stubble: { regions: { jaw: 1, chin: 1, moustache: 1, neck: 0.8 }, length: 0.0011, layers: 1, density: 0.62 },
  moustache: { regions: { moustache: 1 }, length: 0.0045, layers: 3, density: 0.95 },
  goatee: { regions: { moustache: 0.9, chin: 1.15 }, length: 0.006, layers: 3, density: 0.95 },
  shortBeard: { regions: { jaw: 1, chin: 1.15, moustache: 0.85, neck: 0.75 }, length: 0.0045, layers: 3, density: 0.95 },
  fullBeard: { regions: { jaw: 1, chin: 1.7, moustache: 0.8, neck: 1.1 }, length: 0.0095, layers: 4, density: 1 },
});

/**
 * Weights of the named regions for every vertex of a body: `positions` and `normals` are flat xyz arrays (neutral base).
 * Returns { region: { indices: Uint32Array, weights: Float32Array } } with the vertices whose weight is above `min`.
 */
export function faceRegionWeights(positions, normals, names = Object.keys(REGIONS), min = 0.02) {
  const out = {};
  for (const name of names) {
    const fn = REGIONS[name];
    if (!fn) throw new Error(`Unknown face region: ${name}`);
    const indices = [], weights = [];
    for (let i = 0, n = positions.length / 3; i < n; i++) {
      const y = positions[i * 3 + 1];
      if (y < 1.38 || y > 1.6) continue;
      const p = [positions[i * 3], y, positions[i * 3 + 2]];
      const w = fn(p, [normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]]);
      if (w > min) { indices.push(i); weights.push(Math.min(1, w)); }
    }
    out[name] = { indices: Uint32Array.from(indices), weights: Float32Array.from(weights) };
  }
  return out;
}

/**
 * The vertices a facial hair style covers, from faceRegionWeights(): per vertex the strongest region weight and the
 * weight-averaged strand length in metres. Returns { indices, weights, lengths } for shell.js buildShellGeometry().
 */
export function facialHairSelection(regions, spec) {
  const weight = new Map(), factor = new Map();
  for (const [region, length] of Object.entries(spec.regions)) {
    const { indices, weights } = regions[region];
    indices.forEach((v, i) => {
      const w = weights[i], old = weight.get(v) ?? 0;
      factor.set(v, ((factor.get(v) ?? 0) * old + length * w) / Math.max(1e-6, old + w));
      weight.set(v, Math.max(old, w));
    });
  }
  const indices = Uint32Array.from(weight.keys());
  return { indices, weights: Float32Array.from(indices, v => weight.get(v)), lengths: Float32Array.from(indices, v => spec.length * factor.get(v)) };
}
