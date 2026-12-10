// Paint finishes: one material model for every vehicle class. A finish is a set of MeshPhysicalMaterial parameters plus the car-paint
// patch's uniforms (paint-material.js). Pure data and validation, no three.js: the build record's `paint` block (VEHICLE_SYSTEM_DIRECTION
// section 9) resolves to these numbers headless, so a save, the garage UI and a test can all read them.
//
// Every finish compiles to one of three shader programs, so the whole catalogue costs three programs per material, all prewarmed:
//   coat   base + clear coat (solid, metallic, wrap)
//   pearl  coat + thin-film iridescence (pearl)
//   bare   no clear coat (matte, satin, chrome)
// Within a program everything else (flake, orange peel, the secondary colour, wear, livery) is a uniform, so changing a car's finish
// or quality tier never compiles anything.

export const FINISH_PROGRAMS = Object.freeze(['coat', 'pearl', 'bare']);

// Physical references for the numbers:
// - clear coat: an automotive 2K clear is ~40-60 um of polyurethane, IOR ~1.5, gloss roughness 0.02-0.04 (A3e research, Unreal and
//   VRED clear-coat models);
// - the base coat under it is a dielectric diffuse layer; a metallic base carries aluminium flakes, which read as partial metalness
//   plus a sparkling, slightly rough flake normal;
// - pearl (mica) base coats shift hue with angle: thin-film interference on TiO2-coated mica (a higher-index film), 300-560 nm;
//   without a thickness map three draws the range's maximum;
// - the flop: flat-lying flakes make a metallic light face-on and dark edge-on; a pearl's mica turns cool lilac towards the edges.
//   `flop` is that edge colour as a multiplier of the base, and how far it goes;
// - satin and matte clears scatter: no glossy layer, roughness ~0.35 and ~0.7;
// - chrome is a metal at roughness ~0.05 with no paint layer.
export const FINISHES = Object.freeze({
  solid: Object.freeze({
    program: 'coat', roughness: 0.42, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03,
    flake: 0, flakeScale: 0, peel: 1, pearl: 0,
  }),
  metallic: Object.freeze({
    program: 'coat', roughness: 0.34, metalness: 0.62, clearcoat: 1, clearcoatRoughness: 0.03,
    flake: 0.6, flakeScale: 1, peel: 1, pearl: 0, flop: Object.freeze([0.45, 0.48, 0.54, 0.65]),
  }),
  pearl: Object.freeze({
    program: 'pearl', roughness: 0.3, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.03,
    flake: 0.35, flakeScale: 0.7, peel: 1, pearl: 1, iridescenceIOR: 1.4, iridescenceThickness: Object.freeze([300, 560]),
    // A warm face turning cool lilac towards the edges: a warm-only shift read as a plain cream in the blind review, and a shift
    // to 0.8 of red and green as plain gloss white with one lilac line on the hood edge (blind review 12).
    flop: Object.freeze([0.64, 0.68, 1.06, 1]),
  }),
  // Satin's one layer mirrors the open sky as a broad soft band across the hood and roof: at 0.46 it barely showed, and satin read
  // as a solid in another colour (blind review 12).
  satin: Object.freeze({
    program: 'bare', roughness: 0.36, metalness: 0.12, clearcoat: 0, clearcoatRoughness: 0,
    flake: 0.2, flakeScale: 0.6, peel: 0, pearl: 0,
  }),
  matte: Object.freeze({
    program: 'bare', roughness: 0.72, metalness: 0.02, clearcoat: 0, clearcoatRoughness: 0,
    flake: 0, flakeScale: 0, peel: 0, pearl: 0,
  }),
  chrome: Object.freeze({
    program: 'bare', roughness: 0.06, metalness: 1, clearcoat: 0, clearcoatRoughness: 0,
    flake: 0, flakeScale: 0, peel: 0, pearl: 0,
  }),
  // A wrap is a printed vinyl film: its colour comes from the livery texture in UV1 (livery.js), under a thin satin laminate. The
  // laminate's soft, broad sheen (no mirror-sharp skyline line) is what tells a wrap from paint at a glance.
  wrap: Object.freeze({
    program: 'coat', roughness: 0.38, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.2,
    flake: 0, flakeScale: 0, peel: 0, pearl: 0, wrap: 1,
  }),
});
export const FINISH_NAMES = Object.freeze(Object.keys(FINISHES));

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const clamp01 = value => Math.min(1, Math.max(0, value));

// '#abc' or '#aabbcc' -> [r, g, b] in 0..1 (sRGB, as written).
export function parseHex(value) {
  if (typeof value !== 'string' || !HEX.test(value)) return null;
  const hex = value.length === 4 ? value.slice(1).split('').map(c => c + c).join('') : value.slice(1);
  return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
}

// Secondary-colour masks a build can name. `roof` is everything above the beltline (the top 30 % of the body's height), `lower` the
// band under the sills and bumpers (the bottom 22 %), `none` turns it off. Livery masks come from the livery texture instead.
export const SECONDARY_MASKS = Object.freeze({ none: 0, roof: 1, lower: 2 });

// One paint layer of a build record: { color, finish, flake?, pearl? } -> the numbers the material and the patch take. Unknown finishes
// fall back to solid and report it, so an old save never fails to draw.
export function resolveFinish(layer = {}) {
  const errors = [];
  const name = FINISHES[layer.finish] ? layer.finish : 'solid';
  if (layer.finish !== undefined && name !== layer.finish) errors.push(`unknown finish ${layer.finish}`);
  const base = FINISHES[name];
  const color = parseHex(layer.color ?? '#808080');
  if (!color) errors.push(`bad colour ${layer.color}`);
  const flake = Number.isFinite(layer.flake) ? clamp01(layer.flake) : base.flake;
  const pearl = Number.isFinite(layer.pearl) ? clamp01(layer.pearl) : base.pearl;
  return {
    name, program: base.program, color: color ?? [0.5, 0.5, 0.5], errors,
    roughness: base.roughness, metalness: base.metalness, clearcoat: base.clearcoat, clearcoatRoughness: base.clearcoatRoughness,
    flake, flakeScale: base.flakeScale, peel: base.peel, pearl,
    iridescenceIOR: base.iridescenceIOR ?? 1.3, iridescenceThickness: base.iridescenceThickness ?? [100, 400],
    wrap: base.wrap ?? 0,
    flop: base.flop ? [base.flop[0], base.flop[1], base.flop[2], base.flop[3] * (base.pearl > 0 ? pearl : 1)] : [1, 1, 1, 0],
  };
}

// The build record's paint block -> { primary, secondary, mask, wrap }. `secondary` is null without one.
export function resolvePaint(paint = {}) {
  const primary = resolveFinish(paint.primary ?? paint);
  const secondary = paint.secondary ? resolveFinish(paint.secondary) : null;
  const mask = SECONDARY_MASKS[paint.secondary?.mask ?? 'none'] ?? 0;
  const errors = [...primary.errors, ...(secondary?.errors ?? [])];
  if (paint.secondary?.mask !== undefined && !(paint.secondary.mask in SECONDARY_MASKS)) errors.push(`unknown mask ${paint.secondary.mask}`);
  // A wrap finish without a wrap id still draws: the livery texture is blank and the primary colour shows.
  return { primary, secondary, mask: secondary ? mask : 0, wrap: paint.wrap ?? null, errors };
}

// Validation for the build record (the garage and save layers call it before storing a record).
export function validatePaint(paint) {
  if (!paint || typeof paint !== 'object') return { ok: false, errors: ['paint must be an object'] };
  const { errors } = resolvePaint(paint);
  return { ok: errors.length === 0, errors };
}

// The program a finish compiles to, for prewarming: every program a set of finishes needs.
export const programsFor = names => [...new Set(names.map(name => (FINISHES[name] ?? FINISHES.solid).program))];
