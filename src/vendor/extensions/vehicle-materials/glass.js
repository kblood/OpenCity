// Glass v2: three kinds of vehicle glazing, each breaking the way it does on a real car, all drawn by one patch per material whose
// cracks are uniforms (so the first crack on a pane compiles nothing):
//   laminated  windscreens: a PVB interlayer holds the glass, so a hit leaves a crushed white star, radial cracks and, harder, a
//              spider web of rings, and the pane stays in place
//   tempered   side, rear and roof glass: no partial cracks. A hard enough hit crazes the whole pane evenly (a network of ~5 cm
//              plates and the ~12 mm cubes inside them, no star); it hangs in the frame a moment, then drops out in a burst of
//              instanced cubes (createGlassBursts), leaving a few cubes on the sill
//   acrylic    lamp covers: cracks and stress-whitened crazing round the hit, then a broken lens with a jagged hole. An opaque
//              lamp (an emissive surface with no cover) breaks the same way with a sparser web, its cracks dark fractures (no
//              cover to scatter white) and its hole showing the dark housing
// Cracks are placed in the pane's own frame (the mesh's local position and normal), so they ride on a door that opens. A crack keeps
// the normal of the pane where it hit, and draws only where the glass faces the same way: a windscreen and the quarter light next
// to it can share one mesh, and a star must not wrap round onto the side glass.
// Tint (privacy glass) is the material's colour and opacity: `applyTint`, no shader.

export const GLASS_PROGRAM_KEY = 'oc-vm-glass-1';
export const GLASS_KINDS = Object.freeze({ laminated: 0, tempered: 1, acrylic: 2 });
const MAX_CRACKS = 4;
// A mesh (or one connected piece of a mesh) whose box diagonal is under this is one lamp or its cover; a larger one spans several.
const LAMP_SIZE = 0.8;
const WINDSCREEN = /windshield|windscreen/i;
// `(?<!back)light`: a rear window is often called the backlight (A8 carkit Glass_Backlight); it is tempered, not a lamp cover.
const LENS = /lens|lamp|(?<!back)light|indicator|beacon/i;
// A pane named for where it sits in the body (door, quarter, rear, hatch, roof...) is a window, never a lamp cover.
const WINDOW = /door|quarter|rear|hatch|tailgate|roof|backlight|window|vent|windshield|windscreen/i;
// A door mirror's glass is bonded to its backing plate: it cracks where it sits and never drops out (A8 carkit Mirror_L_Glass).
const MIRROR = /mirror/i;

// The kind of a glazing mesh: windscreens and mirror glass are laminated (they crack in place), lamp covers acrylic (an indicator
// in a mirror cap too), the rest tempered.
export function glassKind(mesh, material, root) {
  for (let at = mesh; at; at = at === root ? null : at.parent) if (WINDSCREEN.test(at.name ?? '')) return GLASS_KINDS.laminated;
  if (LENS.test(material?.name ?? '') || LENS.test(mesh.name ?? '')) return GLASS_KINDS.acrylic;
  if (WINDSCREEN.test(material?.name ?? '')) return GLASS_KINDS.laminated;
  for (let at = mesh; at; at = at === root ? null : at.parent) if (MIRROR.test(at.name ?? '')) return GLASS_KINDS.laminated;
  if (MIRROR.test(material?.name ?? '')) return GLASS_KINDS.laminated;
  return GLASS_KINDS.tempered;
}

const VERTEX_DECLARE = `
  varying vec3 vOcGlassP;
  varying vec3 vOcGlassN;`;
const VERTEX_BODY = `
  vOcGlassP = transformed;
  vOcGlassN = objectNormal;`;
const FRAGMENT_DECLARE = `
  uniform vec4 uOcCrack[${MAX_CRACKS}];     // xyz centre (mesh frame), w radius (m)
  uniform vec4 uOcCrackN[${MAX_CRACKS}];    // xyz the pane's normal at the hit (mesh frame; 0 = any), w 1: dark fractures (opaque lamp),
                                            // -1: a lamp cover, white cracks and stress-whitened crazing round the hit
  uniform vec4 uOcCrackInfo[${MAX_CRACKS}]; // x seed, y web (0 star .. 1 dense spider web), z rings, w hole (share of the radius;
                                            // negative on an opaque lamp: the hole is the dark housing, not cut out)
  uniform vec4 uOcGlass;                    // x kind (GLASS_KINDS), y crack count, z crazed (tempered, 0..1), w detail
  varying vec3 vOcGlassP;
  varying vec3 vOcGlassN;
  float ocGlassCrack;
  float ocGlassDark;
  float ocGlassHole;
  float ocGH(float a, float b) { return fract(sin(a * 127.1 + b * 311.7) * 43758.5453); }
  float ocGN(float x, float salt) { float i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f); return mix(ocGH(i, salt), ocGH(i + 1.0, salt), f); }
  float ocGLine(float d, float w, float fw) { fw = max(fw, 1e-6); return clamp((w * 0.5 + fw * 0.5 - d) / fw, 0.0, 1.0) * min(1.0, w / fw); }
  // The pane's tangent frame from its normal (stable over a flat or gently curved pane).
  void ocGFrame(vec3 n, out vec3 t1, out vec3 t2) {
    t1 = normalize(abs(n.y) < 0.9 ? cross(n, vec3(0.0, 1.0, 0.0)) : cross(n, vec3(1.0, 0.0, 0.0)));
    t2 = cross(n, t1);
  }
  // Where spoke "idx" (unwrapped index, so the sector maths needs no wrap) crosses radius "r", in spoke units: its jitter and its
  // wander, the same as the spoke lines below, so a ring's corner sits on the spoke it is drawn to.
  float ocGSpokeAt(float idx, float k, float seed, float r) {
    float i = mod(idx, k);
    return idx + (ocGH(i, seed) - 0.5) * 0.3 + (ocGN(r * 22.0, i + seed * 3.0) - 0.5) * 0.3 * smoothstep(0.0, 0.05, r);
  }
  float ocGSpokeLen(float idx, float k, float seed, float R) { return R * (0.5 + 0.5 * ocGH(mod(idx, k), seed + 3.0)); }
  float ocGCorner(float idx, float k, float seed, float rr, float fr) { return rr * (0.85 + 0.3 * ocGH(mod(idx, k), seed + fr * 7.0)); }
  // One spoke family, nearest spokes i0 and i0 + 1, and the web's rings across the pixel's sector.
  float ocGStar(vec2 q, float R, vec4 info, float detail, out float hole) {
    // The pixel's footprint in the pane (metres), taken before any branch: the line widths below come from it, not from the
    // derivative of a folded distance (|g| has none at a line's centre, which drew thin cracks as dotted lines in blind review 10).
    float fwQ = max(length(fwidth(q)) * 0.75, 1e-6);
    float dist = length(q);
    hole = 0.0;
    if (dist > R * 1.05) return 0.0;
    float seed = info.x, web = info.y;
    float k = 7.0 + mod(seed, 7.0);
    float f = (atan(q.y, q.x) / 6.2831853 + 0.5) * k;
    float i0 = floor(f);
    float w = mix(0.0016, 0.0026, web);
    float lines = 0.0;
    for (int s = 0; s < 2; s++) {
      float idx = i0 + float(s);
      float lateral = abs(f - ocGSpokeAt(idx, k, seed, dist)) / k * 6.2831853 * dist;
      float len = ocGSpokeLen(idx, k, seed, R);
      lines = max(lines, ocGLine(lateral, w, fwQ) * (1.0 - smoothstep(len * 0.8, len, dist)));
      // A faint scatter halo along the line, which is what reads from a few metres away.
      // (Not at the centre, where every spoke's halo overlaps into a glowing blob.)
      lines = max(lines, 0.3 * ocGLine(lateral, w * 4.0, fwQ) * (1.0 - smoothstep(len * 0.6, len, dist)) * smoothstep(R * 0.05, R * 0.2, dist));
    }
    // The web: concentric rings, each an arc from spoke to spoke with its corners at their own radii (so not a perfect circle). A
    // segment is drawn only where both its spokes reach past it, and it ends on them: straight chords between the nominal spoke
    // angles, some past the spokes' ends, read as loose, stretched polygons in blind review 10. The inner ring is whole; the outer
    // ones may miss a segment.
    int rings = int(info.z);
    for (int r = 0; r < 6; r++) {
      if (r >= rings) break;
      float fr = float(r);
      float rr = R * (0.16 + 0.6 * (fr + 0.5) / info.z);
      // Which side of the two nearest spokes the pixel is at this radius (a spoke wanders up to 0.3 of a sector off its slot).
      float sA = ocGSpokeAt(i0, k, seed, ocGCorner(i0, k, seed, rr, fr));
      float sB = ocGSpokeAt(i0 + 1.0, k, seed, ocGCorner(i0 + 1.0, k, seed, rr, fr));
      float lo = i0 + (f < sA ? -1.0 : (f > sB ? 1.0 : 0.0));
      float rLo = ocGCorner(lo, k, seed, rr, fr), rHi = ocGCorner(lo + 1.0, k, seed, rr, fr);
      float sLo = ocGSpokeAt(lo, k, seed, rLo), sHi = ocGSpokeAt(lo + 1.0, k, seed, rHi);
      float ring = mix(rLo, rHi, clamp((f - sLo) / max(sHi - sLo, 1e-3), 0.0, 1.0));
      float reach = step(rLo, ocGSpokeLen(lo, k, seed, R) * 0.8) * step(rHi, ocGSpokeLen(lo + 1.0, k, seed, R) * 0.8);
      float present = r == 0 ? 1.0 : step(ocGH(mod(lo, k), seed + fr * 13.0 + 5.0), 0.55 + 0.45 * web);
      lines = max(lines, ocGLine(abs(dist - ring), w * 0.8, fwQ) * reach * present);
    }
    // The crushed centre: pulverised glass, a small white rosette.
    float crush = 0.8 * (1.0 - smoothstep(R * 0.015 + 0.003, R * 0.035 + 0.008, dist));
    if (info.w != 0.0) {
      float jag = abs(info.w) * R * (0.8 + 0.4 * ocGN(f * 2.0, seed + 9.0));
      hole = step(dist, jag) * sign(info.w);
    }
    return max(lines, crush);
  }
  // Crazed tempered glass: cell edges of a jittered grid (Voronoi F2 - F1) of "cell" metres, "width" wide, and "far" (their
  // mean) once they blur. Called for the plates (~5 cm, crisp) and the cubes inside them (~12 mm, soft).
  float ocGDice(vec2 q, float cell, float width, float far) {
    vec2 p = q / cell, ip = floor(p), fp = p - ip;
    float f1 = 8.0, f2 = 8.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(float(x), float(y));
      vec2 c = o + vec2(ocGH(ip.x + o.x, ip.y + o.y), ocGH(ip.y + o.y + 17.0, ip.x + o.x)) * 0.8 + 0.1;
      float d = length(c - fp);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
    }
    float edge = (f2 - f1) * cell;
    // The filter width from the pixel's footprint on the pane (metres), not from fwidth(edge): F2 - F1 has a kink at every cell
    // border, and its derivative, taken per 2x2 pixel quad, jumped there, so far cubes drew as a mosaic of 2x2 blocks (blind
    // review 11). The edge distance changes about as fast as the position does.
    float fw = length(fwidth(q));
    return mix(ocGLine(edge, width, fw), far, smoothstep(cell * 0.12, cell * 0.5, fw));
  }
  void ocGlass() {
    ocGlassCrack = 0.0;
    ocGlassDark = 0.0;
    ocGlassHole = 0.0;
    int count = int(uOcGlass.y);
    vec3 n = normalize(vOcGlassN);
    vec3 t1, t2;
    ocGFrame(n, t1, t2);
    float hole = 0.0, frost = 0.0;
    vec2 frostQ = vec2(0.0);
    for (int i = 0; i < ${MAX_CRACKS}; i++) {
      if (i >= count) break;
      // Only glass facing the way the pane faced at the hit (both windings: a double-sided pane's normal can point in). A lamp
      // cover (acrylic, uOcGlass.x 2) is small and curves round the corner, so its crack reaches further round it.
      vec3 cn = uOcCrackN[i].xyz;
      bool anyWay = dot(cn, cn) < 0.25;
      float facingFrom = uOcGlass.x > 1.5 ? 0.35 : 0.75;
      float facing = anyWay ? 1.0 : smoothstep(facingFrom, facingFrom + 0.15, abs(dot(n, cn)));
      if (facing <= 0.0) continue;
      vec3 axis = anyWay ? n : normalize(cn);
      vec3 c1, c2;
      ocGFrame(axis, c1, c2);
      vec3 r = vOcGlassP - uOcCrack[i].xyz;
      r -= axis * dot(r, axis);
      float h;
      float star = ocGStar(vec2(dot(r, c1), dot(r, c2)), uOcCrack[i].w, uOcCrackInfo[i], uOcGlass.w, h) * facing;
      // A lamp with no cover has nothing to scatter light white: its fractures are dark lines (a white web over a whole pod read as
      // a paper lamp in blind review 9).
      if (uOcCrackN[i].w > 0.5) ocGlassDark = max(ocGlassDark, star); else ocGlassCrack = max(ocGlassCrack, star);
      // A struck lamp cover (uOcCrackN w -1) is stress-whitened round the hole: fine crazing, ~2 cm cells, that frosts the plastic
      // out to most of the crack. Spokes and a hole alone read as a whole lamp from the street: the hole shows the chrome reflector,
      // which is what an intact headlamp shows too (blind review M1-E 2). Its edge wanders with the angle. The strongest cover crack
      // at this pixel is drawn by the crazing loop below (one call site: see ocLoops in the paint patch).
      if (uOcCrackN[i].w < -0.5) {
        vec2 qc = vec2(dot(r, c1), dot(r, c2));
        float a = atan(qc.y, qc.x), salt = uOcCrackInfo[i].x;
        float reach = uOcCrack[i].w * (0.8 + 0.12 * sin(a * 3.0 + salt) + 0.08 * sin(a * 5.0 + salt * 1.7));
        float zone = (1.0 - smoothstep(reach * 0.55, reach, length(qc))) * facing;
        if (zone > frost) { frost = zone; frostQ = qc + fract(salt * 0.137) * 7.0; }
      }
      hole = max(hole, h * facing);
      ocGlassHole = max(ocGlassHole, -h * facing);
    }
    if (uOcGlass.z > 0.0 || frost > 0.0) {
      // The plates and the cubes inside them (a crazed tempered pane), then a struck cover's whitening, as one loop body (the trip
      // count goes through a uniform, so it is not unrolled).
      vec2 q = vec2(dot(vOcGlassP, t1), dot(vOcGlassP, t2));
      float crazed = 0.0, frosted = 0.0;
      int layers = 3 + int(min(uOcGlass.w, 0.0));
      for (int k = 0; k < layers; k++) {
        bool plates = k == 0, cubes = k == 1;
        if (k < 2 ? uOcGlass.z <= 0.0 : frost <= 0.0) continue;
        float edges = ocGDice(plates ? q : cubes ? q + 3.7 : frostQ, plates ? 0.05 : cubes ? 0.012 : 0.02,
          plates ? 0.0016 : cubes ? 0.001 : 0.0011, plates ? 0.16 : cubes ? 0.12 : 0.4);
        if (k < 2) crazed = max(crazed, edges * (plates ? 0.95 : 0.55)); else frosted = edges * frost;
      }
      ocGlassCrack = max(ocGlassCrack, max(crazed * uOcGlass.z, frosted));
    }
    if (hole > 0.5) discard;
    ocGlassHole = step(0.5, ocGlassHole);
  }`;
const COLOR = `
  #include <color_fragment>
  ocGlass();
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.88, 0.9), ocGlassCrack * 0.85);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02), ocGlassDark * 0.75);
  diffuseColor.a = mix(diffuseColor.a, 0.96, ocGlassCrack);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012), ocGlassHole);`;
const ROUGHNESS = `
  #include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.55, max(ocGlassCrack, ocGlassDark));
  roughnessFactor = mix(roughnessFactor, 0.9, ocGlassHole);`;
// A broken lamp's glow: out in the hole, dimmed along the cracks (so they read on a lit lamp).
const EMISSIVE = `
  #include <emissivemap_fragment>
  totalEmissiveRadiance *= (1.0 - ocGlassHole) * (1.0 - ocGlassCrack * 0.6) * (1.0 - ocGlassDark * 0.85);`;
const LIGHTS = `
  #include <lights_physical_fragment>
  #ifdef USE_TRANSMISSION
    material.transmission *= 1.0 - ocGlassCrack;
  #endif`;
const HOOKS = [['#include <color_fragment>', COLOR], ['#include <roughnessmap_fragment>', ROUGHNESS],
  ['#include <emissivemap_fragment>', EMISSIVE]];

export function patchGlassShader(shader, uniforms) {
  Object.assign(shader.uniforms, uniforms);
  let fragment = shader.fragmentShader;
  for (const [hook, replacement] of HOOKS) {
    if (!fragment.includes(hook)) throw new Error(`vehicle-materials: glass hook ${hook} is missing`);
    fragment = fragment.replace(hook, replacement);
  }
  if (fragment.includes('#include <lights_physical_fragment>')) fragment = fragment.replace('#include <lights_physical_fragment>', LIGHTS);
  shader.fragmentShader = fragment.replace('#include <common>', `#include <common>\n${FRAGMENT_DECLARE}`);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERTEX_DECLARE}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_BODY}`);
}

function glassUniforms(THREE, kind, from) {
  return {
    uOcCrack: { value: Array.from({ length: MAX_CRACKS }, (_, i) => from ? from.uOcCrack.value[i].clone() : new THREE.Vector4()) },
    uOcCrackN: { value: Array.from({ length: MAX_CRACKS }, (_, i) => from ? from.uOcCrackN.value[i].clone() : new THREE.Vector4()) },
    uOcCrackInfo: { value: Array.from({ length: MAX_CRACKS }, (_, i) => from ? from.uOcCrackInfo.value[i].clone() : new THREE.Vector4()) },
    uOcGlass: { value: from ? from.uOcGlass.value.clone() : new THREE.Vector4(kind, 0, 0, 1) },
  };
}
const installed = new WeakMap();
export const glassUniformsOf = material => installed.get(material)?.uniforms ?? null;
export const isGlassPatched = material => installed.has(material);

// Same chaining as the paint patch (paint-material.js installPaint): earlier hooks and keys are kept, clone() re-installs it.
export function installGlass(material, { THREE, kind = GLASS_KINDS.tempered, from } = {}) {
  if (installed.has(material)) return installed.get(material).uniforms;
  const uniforms = glassUniforms(THREE, kind, from);
  installed.set(material, { uniforms, kind });
  const compile = material.onBeforeCompile, key = material.customProgramCacheKey;
  const ownKey = Object.hasOwn(material, 'customProgramCacheKey');
  material.onBeforeCompile = function (shader, renderer) {
    compile?.call(this, shader, renderer);
    patchGlassShader(shader, uniforms);
  };
  material.customProgramCacheKey = function () { return `${ownKey ? key.call(this) : ''}|${GLASS_PROGRAM_KEY}`; };
  const cloneBefore = Object.hasOwn(material, 'clone') ? material.clone : null;
  material.clone = function () {
    const copy = cloneBefore ? cloneBefore.call(this) : Object.getPrototypeOf(this).clone.call(this);
    if (!cloneBefore) { copy.onBeforeCompile = compile ?? copy.onBeforeCompile; if (ownKey) copy.customProgramCacheKey = key; }
    installGlass(copy, { THREE, kind, from: uniforms });
    return copy;
  };
  material.needsUpdate = true;
  return uniforms;
}

// Crack a (car's own) glass material at `point` (mesh frame; `normal` the pane's normal there). `severity` 0..1: a star at 0, a
// dense web at 1; a laminated pane takes up to four separate hits, the newest replacing the oldest. Tempered panes craze all over,
// evenly, instead (they cannot crack partially; no star, no spokes). `opaque`: an emissive lamp with no cover: a sparser web of dark
// fractures, and a hole that shows the dark housing. Returns the crack index (0 for a tempered pane), or -1.
// `span`: half the diagonal of the lamp cover that broke (m), when it is known: an acrylic crack reaches most of the way across it.
export function crackGlass(material, { point, normal = null, severity = 0.5, seed = 1, tier, kind, opaque = false, span = 0 } = {}) {
  const entry = installed.get(material);
  if (!entry || !point) return -1;
  const { uniforms } = entry;
  const glassKindValue = kind ?? entry.kind;
  const glass = uniforms.uOcGlass.value;
  glass.w = tier?.detail ?? 1;
  if (glassKindValue === GLASS_KINDS.tempered) {
    glass.z = Math.max(glass.z, Math.min(1, 0.4 + severity));
    return 0;
  }
  const at = Math.min(MAX_CRACKS - 1, glass.y | 0);
  const slot = glass.y >= MAX_CRACKS ? (seed >>> 0) % MAX_CRACKS : at;
  // A lamp cover's crack spans most of a headlamp (~0.14 m at a crash's severity; at ~0.1 a small lamp still read as whole).
  // Across most of the cover when its size is known: a 14 cm crack on a headlamp of a merged lamp mesh read as a whole lamp
  // against a crazed one (blind review 10).
  const radius = glassKindValue === GLASS_KINDS.acrylic ? Math.max(0.05 + severity * 0.1, Math.min(0.3, span * 0.8)) : 0.12 + severity * 0.38;
  uniforms.uOcCrack.value[slot].set(point[0], point[1], point[2], radius);
  // An opaque lamp's pod is small and its fractures dark: a full web of rings over it read as one blot, so it keeps a sparse one.
  // Its emitter is dead across most of the hit (the hole: the dark housing, the glow cut), not lit round a small hole: a crumpled
  // LED strip still glowing read as a white pod after the crash (blind review 9).
  const pod = opaque && glassKindValue === GLASS_KINDS.acrylic;
  // (Any facing for a pod: a crumpled strip curls past the hit's normal, and the curled part kept glowing.)
  const facing = pod ? [0, 0, 0] : [normal?.[0] ?? 0, normal?.[1] ?? 0, normal?.[2] ?? 0];
  // A cover (acrylic, not a pod) is marked -1: the shader whitens the plastic round the hit as well as cracking it.
  const cover = glassKindValue === GLASS_KINDS.acrylic && !opaque;
  uniforms.uOcCrackN.value[slot].set(facing[0], facing[1], facing[2], pod ? 1 : cover ? -1 : 0);
  const rings = Math.min(tier?.crackRings ?? 5, Math.round(1 + severity * 5), pod ? 3 : 6);
  const hole = (glassKindValue === GLASS_KINDS.acrylic && severity > 0.6 ? (pod ? 0.7 : 0.35) : 0) * (opaque ? -1 : 1);
  uniforms.uOcCrackInfo.value[slot].set((seed % 997) + 1, Math.min(pod ? 0.6 : 1, 0.15 + severity), rings, hole);
  glass.y = Math.min(MAX_CRACKS, Math.max(glass.y, slot + 1));
  return slot;
}

export function clearGlass(material) {
  const uniforms = glassUniformsOf(material);
  if (!uniforms) return;
  uniforms.uOcGlass.value.y = 0;
  uniforms.uOcGlass.value.z = 0;
}

// Privacy tint: darker, more opaque (no shader).
export function applyTint(material, { tint = 0, color = '#1b2226' } = {}, THREE) {
  if (!material.color) return material;
  const base = material.userData.ocTintBase ??= { color: material.color.clone(), opacity: material.opacity };
  material.color.copy(base.color).lerp(new THREE.Color(color), Math.min(1, Math.max(0, tint)));
  material.opacity = Math.min(1, base.opacity + tint * 0.3);
  return material;
}

// ---- tempered bursts -------------------------------------------------------------------------------------------------------------
// One instanced mesh of glass cubes per system, reused: a shattered pane throws `count` cubes from points on its surface, outwards
// and down, bouncing once on the road and fading after `life` seconds. `update(dt)` runs only while a burst is alive.
export function createGlassBursts({ THREE, parent, capacity = 480, life = 2.6, groundY = () => 0 } = {}) {
  const geometry = new THREE.BoxGeometry(0.014, 0.011, 0.012);
  const material = new THREE.MeshStandardMaterial({ name: 'Glass_Burst', color: '#cfe3e6', roughness: 0.08, metalness: 0,
    transparent: true, opacity: 0.85, depthWrite: false });
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = 'glass-bursts';
  mesh.count = 0;
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  parent?.add(mesh);
  const P = new Float32Array(capacity * 3), V = new Float32Array(capacity * 3), R = new Float32Array(capacity * 4), A = new Float32Array(capacity);
  const G = new Float32Array(capacity);
  let alive = 0, next = 0;
  const matrix = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), e = new THREE.Euler();
  const triangle = new THREE.Triangle(), point = new THREE.Vector3(), normal = new THREE.Vector3();

  function burst(pane, options = {}) {
    const { count = 90, push = 1.6, velocity = [0, 0, 0] } = options;
    const geometryOf = pane.geometry, position = geometryOf?.attributes?.position;
    if (!position || count <= 0) return 0;
    pane.updateWorldMatrix(true, false);
    const index = geometryOf.index;
    const triangles = (index ? index.count : position.count) / 3 | 0;
    const ground = options.ground ?? groundY(pane);
    let made = 0;
    for (let i = 0; i < count; i++) {
      const t = Math.floor(Math.random() * triangles);
      const a = index ? index.getX(t * 3) : t * 3, b = index ? index.getX(t * 3 + 1) : t * 3 + 1, c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      triangle.a.fromBufferAttribute(position, a).applyMatrix4(pane.matrixWorld);
      triangle.b.fromBufferAttribute(position, b).applyMatrix4(pane.matrixWorld);
      triangle.c.fromBufferAttribute(position, c).applyMatrix4(pane.matrixWorld);
      let u = Math.random(), v = Math.random();
      if (u + v > 1) { u = 1 - u; v = 1 - v; }
      point.copy(triangle.a).addScaledVector(s.subVectors(triangle.b, triangle.a), u).addScaledVector(p.subVectors(triangle.c, triangle.a), v);
      triangle.getNormal(normal);
      const k = next;
      next = (next + 1) % capacity;
      P.set([point.x, point.y, point.z], k * 3);
      const out = (Math.random() - 0.3) * push;
      V.set([velocity[0] + normal.x * out + (Math.random() - 0.5) * 0.6, velocity[1] + normal.y * out + Math.random() * 0.8,
        velocity[2] + normal.z * out + (Math.random() - 0.5) * 0.6], k * 3);
      R.set([Math.random() * 6, Math.random() * 6, Math.random() * 6, 4 + Math.random() * 10], k * 4);
      A[k] = life * (0.7 + Math.random() * 0.3);
      G[k] = ground;
      made++;
    }
    alive = Math.min(capacity, alive + made);
    mesh.count = Math.max(mesh.count, Math.min(capacity, next === 0 ? capacity : Math.max(next, mesh.count)));
    return made;
  }

  function update(dt) {
    if (!alive) return false;
    let live = 0;
    for (let k = 0; k < mesh.count; k++) {
      if (A[k] <= 0) { matrix.makeScale(0, 0, 0); mesh.setMatrixAt(k, matrix); continue; }
      A[k] -= dt;
      V[k * 3 + 1] -= 9.81 * dt;
      for (let i = 0; i < 3; i++) P[k * 3 + i] += V[k * 3 + i] * dt;
      if (P[k * 3 + 1] < G[k]) {
        P[k * 3 + 1] = G[k];
        V[k * 3 + 1] = Math.abs(V[k * 3 + 1]) * 0.25;
        V[k * 3] *= 0.5; V[k * 3 + 2] *= 0.5;
        R[k * 4 + 3] *= 0.6;
      }
      const spin = R[k * 4 + 3] * (A[k] > 0 ? 1 : 0);
      e.set(R[k * 4] + spin * A[k], R[k * 4 + 1] + spin * A[k] * 0.7, R[k * 4 + 2]);
      const scale = Math.min(1, Math.max(0, A[k] / 0.4));
      matrix.compose(p.set(P[k * 3], P[k * 3 + 1], P[k * 3 + 2]), q.setFromEuler(e), s.setScalar(scale));
      mesh.setMatrixAt(k, matrix);
      if (A[k] > 0) live++;
    }
    mesh.instanceMatrix.needsUpdate = true;
    alive = live;
    if (!alive) { mesh.count = 0; next = 0; }
    return alive > 0;
  }

  // A few cubes left lying on the frame's sill after a pane drops out: an instanced mesh beside the pane (same program as the
  // burst), in the pane's own frame along its lowest edge, so they ride with the door.
  const sills = new Set();
  function sill(pane, count = 18) {
    const position = pane.geometry?.attributes?.position;
    if (!position || !pane.parent || count <= 0) return null;
    if (!pane.geometry.boundingBox) pane.geometry.computeBoundingBox();
    const low = pane.geometry.boundingBox.min.y, edge = [];
    for (let i = 0; i < position.count; i++) if (position.getY(i) < low + 0.03) edge.push(i);
    if (!edge.length) return null;
    const cubes = new THREE.InstancedMesh(geometry, material, count);
    cubes.name = 'glass-sill';
    cubes.frustumCulled = false;
    for (let k = 0; k < count; k++) {
      const a = edge[Math.floor(Math.random() * edge.length)], b = edge[Math.floor(Math.random() * edge.length)];
      const f = Math.random();
      p.set(position.getX(a) + (position.getX(b) - position.getX(a)) * f, low + 0.004,
        position.getZ(a) + (position.getZ(b) - position.getZ(a)) * f);
      p.x += (Math.random() - 0.5) * 0.01; p.z += (Math.random() - 0.5) * 0.01;
      e.set(Math.random() * 0.6, Math.random() * 6, Math.random() * 0.6);
      matrix.compose(p, q.setFromEuler(e), s.setScalar(0.8 + Math.random() * 0.4));
      cubes.setMatrixAt(k, matrix);
    }
    cubes.matrixAutoUpdate = false;
    cubes.matrix.copy(pane.matrix);
    pane.parent.add(cubes);
    sills.add(cubes);
    return cubes;
  }
  function dropSill(cubes) {
    if (!cubes || !sills.delete(cubes)) return;
    cubes.removeFromParent();
    cubes.dispose?.();
  }

  return {
    mesh,
    burst,
    sill,
    dropSill,
    update,
    // A one-cube copy for the warm-up pass: compiles the instanced burst program before the first shatter.
    stage() {
      const staged = new THREE.InstancedMesh(geometry, material, 1);
      staged.setMatrixAt(0, matrix.identity());
      staged.frustumCulled = false;
      return new THREE.Group().add(staged);
    },
    get alive() { return alive; },
    dispose() {
      for (const cubes of [...sills]) dropSill(cubes);
      mesh.removeFromParent(); geometry.dispose(); material.dispose(); mesh.dispose?.();
    },
  };
}

// ---- per car ---------------------------------------------------------------------------------------------------------------------
// The glass half of a car's material skin. The damage layer (vehicle-damage/visuals.js paint) hands it each pane or lamp it would
// crack or darken; it answers true when it drew the change itself: the pane gets its own copy of the patched material (same
// program) and the crack goes in as uniforms. A tempered pane crazes, then a moment later drops out as a burst of cubes.
// A crazed pane hangs in its frame a moment before it drops: long enough to see the crazing at play speed.
const BURST_DELAY_MS = [250, 700];
export function createGlassSkin({ THREE, root, tier, bursts, now = () => performance.now(), groundY } = {}) {
  const panes = new Map();   // mesh -> { copies, kind, scheduled }
  const pending = [];        // tempered panes waiting to burst: { mesh, at }
  const hidden = new Set();
  const local = new THREE.Vector3(), world = new THREE.Vector3(), inverse = new THREE.Matrix4(), box = new THREE.Box3();
  const triangle = new THREE.Triangle(), closest = new THREE.Vector3(), best = new THREE.Vector3(), normal = new THREE.Vector3();
  const sillCubes = [];
  const last = new THREE.Vector3(), velocity = new THREE.Vector3();
  const toRoot = new THREE.Matrix4(), rootInverse = new THREE.Matrix4(), centre = new THREE.Vector3();
  let seed = 1, lastAt = -1, disposed = false, lampSurface = null, bestTriangle = -1;
  const islandCache = new WeakMap();   // geometry -> { of: triangle -> island, boxes: island -> Box3 }

  // A pane with nothing in its name to go by that lies over a lamp is that lamp's cover (the Mote's headlamps sit behind a mesh
  // whose only material is "Glass"), so it breaks as acrylic, not tempered: most of its area within ~8 cm of a lamp's surface.
  // Lamp surfaces go into a hash of 8 cm cells once per car (lamp meshes are often merged across the body, so their bounds say
  // little). A pane named as a window never counts, and a rear window over a small high brake lamp is mostly clear of it anyway.
  const LAMP_CELL = 0.08;
  const cellOf = (x, y, z) => `${Math.floor(x / LAMP_CELL)},${Math.floor(y / LAMP_CELL)},${Math.floor(z / LAMP_CELL)}`;
  function lampCells() {
    lampSurface = new Set();
    root.traverse(node => {
      if (!node.isMesh || !(LENS.test(node.name ?? '') || [node.material].flat().some(material => LENS.test(material?.name ?? '')))) return;
      toRoot.multiplyMatrices(rootInverse, node.matrixWorld);
      const position = node.geometry.attributes.position, index = node.geometry.index;
      for (let t = 0, count = (index ? index.count : position.count) / 3 | 0; t < count; t++) {
        triangle.a.fromBufferAttribute(position, index ? index.getX(t * 3) : t * 3).applyMatrix4(toRoot);
        triangle.b.fromBufferAttribute(position, index ? index.getX(t * 3 + 1) : t * 3 + 1).applyMatrix4(toRoot);
        triangle.c.fromBufferAttribute(position, index ? index.getX(t * 3 + 2) : t * 3 + 2).applyMatrix4(toRoot);
        // The whole face, not only its corners: a lamp's big flat faces would leave holes between them.
        const steps = Math.min(16, Math.ceil(Math.max(triangle.a.distanceTo(triangle.b), triangle.b.distanceTo(triangle.c),
          triangle.c.distanceTo(triangle.a)) / LAMP_CELL));
        for (let i = 0; i <= steps; i++) for (let j = 0; i + j <= steps; j++) {
          const u = steps ? i / steps : 0, v = steps ? j / steps : 0;
          centre.copy(triangle.a).multiplyScalar(1 - u - v).addScaledVector(triangle.b, u).addScaledVector(triangle.c, v);
          lampSurface.add(cellOf(centre.x, centre.y, centre.z));
        }
      }
    });
  }
  function coversLamp(mesh) {
    if (WINDOW.test(mesh.name ?? '')) return false;   // its own name only: a car may be called a hatch
    root.updateWorldMatrix(true, true);
    rootInverse.copy(root.matrixWorld).invert();
    if (!lampSurface) lampCells();
    if (!lampSurface.size) return false;
    toRoot.multiplyMatrices(rootInverse, mesh.matrixWorld);
    const position = mesh.geometry.attributes.position, index = mesh.geometry.index;
    let inside = 0, total = 0;
    for (let t = 0, count = (index ? index.count : position.count) / 3 | 0; t < count; t++) {
      triangle.a.fromBufferAttribute(position, index ? index.getX(t * 3) : t * 3).applyMatrix4(toRoot);
      triangle.b.fromBufferAttribute(position, index ? index.getX(t * 3 + 1) : t * 3 + 1).applyMatrix4(toRoot);
      triangle.c.fromBufferAttribute(position, index ? index.getX(t * 3 + 2) : t * 3 + 2).applyMatrix4(toRoot);
      const area = triangle.getArea();
      triangle.getMidpoint(centre);
      total += area;
      const x = Math.floor(centre.x / LAMP_CELL), y = Math.floor(centre.y / LAMP_CELL), z = Math.floor(centre.z / LAMP_CELL);
      search: for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        if (lampSurface.has(`${x + i},${y + j},${z + k}`)) { inside += area; break search; }
      }
    }
    return total > 0 && inside > total * 0.5;
  }

  // Moves `at` (the pane's frame) onto the pane's nearest triangle and keeps that triangle's normal in `normal`.
  function snapOnto(geometry, at) {
    const position = geometry.attributes.position, index = geometry.index;
    const triangles = (index ? index.count : position.count) / 3 | 0;
    let nearest = Infinity;
    for (let t = 0; t < triangles; t++) {
      triangle.a.fromBufferAttribute(position, index ? index.getX(t * 3) : t * 3);
      triangle.b.fromBufferAttribute(position, index ? index.getX(t * 3 + 1) : t * 3 + 1);
      triangle.c.fromBufferAttribute(position, index ? index.getX(t * 3 + 2) : t * 3 + 2);
      triangle.closestPointToPoint(at, closest);
      const distance = closest.distanceToSquared(at);
      if (distance < nearest) { nearest = distance; best.copy(closest); triangle.getNormal(normal); bestTriangle = t; }
    }
    if (nearest < Infinity) at.copy(best);
    return at;
  }
  // The connected pieces of a mesh (welded by position, so a UV seam does not split one), each one's box and its area-weighted normal
  // sum: a lamp mesh merged across the car holds one cover per piece, a glass mesh a windscreen and a rear screen. Once per geometry,
  // on its first break.
  function islandsOf(geometry) {
    // From the rest shape a crushed copy names (vehicle-damage's crumple: same triangles), not the crushed one: the crush tore the
    // Vireo's headlamp lens off its seams, a crack snapped onto a four-triangle scrap took it for the cover, and a 15 cm crack in
    // its corner read as a whole lamp on LOW and MINIMAL (blind review 13).
    geometry = geometry.userData?.restGeometry ?? geometry;
    let found = islandCache.get(geometry);
    if (found) return found;
    const position = geometry.attributes.position, index = geometry.index;
    const triangles = (index ? index.count : position.count) / 3 | 0;
    const welded = new Map(), parent = [];
    const find = a => { while (parent[a] !== a) a = parent[a] = parent[parent[a]]; return a; };
    const corners = new Int32Array(triangles * 3);
    for (let c = 0; c < corners.length; c++) {
      const vertex = index ? index.getX(c) : c;
      const key = `${Math.round(position.getX(vertex) * 1e4)},${Math.round(position.getY(vertex) * 1e4)},${Math.round(position.getZ(vertex) * 1e4)}`;
      let id = welded.get(key);
      if (id === undefined) { id = parent.length; parent.push(id); welded.set(key, id); }
      corners[c] = id;
    }
    for (let c = 0; c < corners.length; c += 3) {
      const a = find(corners[c]);
      for (const other of [corners[c + 1], corners[c + 2]]) { const b = find(other); if (a !== b) parent[b] = a; }
    }
    // Per island its box and the axis its glass faces: the area-weighted normal, each triangle turned to agree with the island's
    // largest (a pane modelled as a closed slab has two big faces whose normals cancel: the Aster's windscreen summed to nothing, and
    // its crack took a direction of rounding noise and drew nowhere, gate 19s).
    const of = new Int32Array(triangles), boxes = new Map(), normals = new Map(), largest = new Map();
    const areaNormal = (t, out) => {
      triangle.a.fromBufferAttribute(position, index ? index.getX(t * 3) : t * 3);
      triangle.b.fromBufferAttribute(position, index ? index.getX(t * 3 + 1) : t * 3 + 1);
      triangle.c.fromBufferAttribute(position, index ? index.getX(t * 3 + 2) : t * 3 + 2);
      return out.copy(triangle.c.sub(triangle.b).cross(triangle.a.sub(triangle.b)));
    };
    for (let t = 0; t < triangles; t++) {
      const island = of[t] = find(corners[t * 3]);
      const islandBox = boxes.get(island) ?? boxes.set(island, new THREE.Box3()).get(island);
      for (let j = 0; j < 3; j++) islandBox.expandByPoint(closest.fromBufferAttribute(position, index ? index.getX(t * 3 + j) : t * 3 + j));
      const big = largest.get(island) ?? largest.set(island, new THREE.Vector3()).get(island);
      if (areaNormal(t, closest).lengthSq() > big.lengthSq()) big.copy(closest);
    }
    for (let t = 0; t < triangles; t++) {
      const sum = normals.get(of[t]) ?? normals.set(of[t], new THREE.Vector3()).get(of[t]);
      areaNormal(t, closest);
      sum.addScaledVector(closest, closest.dot(largest.get(of[t])) < 0 ? -1 : 1);
    }
    found = { of, boxes, normals };
    islandCache.set(geometry, found);
    return found;
  }
  function paint(mesh, { crack = false, kind: hitKind, point, depth = 0.04 } = {}) {
    if (disposed || !mesh?.isMesh || ![mesh.material].flat().some(isGlassPatched)) return false;
    const lamp = hitKind === 'lamp';
    if (!crack && !lamp) return false;
    let pane = panes.get(mesh);
    if (!pane) {
      const own = material => isGlassPatched(material) ? material.clone() : material;
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material);
      const copies = [mesh.material].flat().filter(isGlassPatched);
      let kind = lamp ? GLASS_KINDS.acrylic : glassKind(mesh, copies[0], root);
      if (kind === GLASS_KINDS.tempered && coversLamp(mesh)) kind = GLASS_KINDS.acrylic;
      for (const copy of copies) glassUniformsOf(copy).uOcGlass.value.x = kind;
      pane = { copies, kind, scheduled: false };
      panes.set(mesh, pane);
    }
    // The hit in the pane's own frame, pulled onto the pane (a dent in the door below a window cracks the window's lower edge).
    const geometry = mesh.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (point) {
      root.updateWorldMatrix(true, false);
      mesh.updateWorldMatrix(true, false);
      local.fromArray(point).applyMatrix4(root.matrixWorld).applyMatrix4(inverse.copy(mesh.matrixWorld).invert());
      geometry.boundingBox.clampPoint(local, local);
    } else geometry.boundingBox.getCenter(local);
    // Onto the nearest triangle of the pane, keeping its normal (a pane is a few hundred triangles at most).
    normal.set(0, 0, 0);
    snapOnto(geometry, local);
    // A lamp cover breaks across its face: a crumple that reaches it from outside its box was pulled onto a corner, often one hidden
    // behind the bumper, where a small crack left the lamp looking whole (blind review 8). Half way to the cover's centre instead,
    // and the crack sized to it. The cover is the mesh when it is lamp-sized, else the connected piece the hit landed on (the
    // Vireo's lenses are one mesh across the car: blind review 10); a piece that is no lamp either (the Aster's white LEDs run
    // across the whole nose, and their centre pulled a crash's crack onto the grille: blind review 9) keeps the hit where it is.
    const acrylic = pane.kind === GLASS_KINDS.acrylic;
    let cover = null;
    if (acrylic) {
      if (geometry.boundingBox.getSize(closest).length() < LAMP_SIZE) cover = geometry.boundingBox;
      else if (bestTriangle >= 0) {
        const islands = islandsOf(geometry);
        const piece = islands.boxes.get(islands.of[bestTriangle]);
        if (piece && piece.getSize(closest).length() < LAMP_SIZE) cover = piece;
      }
    }
    const span = cover ? cover.getSize(closest).length() / 2 : 0;
    if (cover) snapOnto(geometry, local.lerp(cover.getCenter(closest), 0.5));
    // A laminated pane cracks across its face: the crack takes the normal of the piece it broke on, not of the triangle the break
    // snapped to. A windscreen crushed at one corner tilts the triangles there, and a crack drawn only on glass facing their way
    // stayed in that corner, hidden by the folded wing (gate 19q: the Aster's windscreen read as whole after its crash). So does a
    // lamp cover: snapped onto its rim, a crack faced up and drew a hole but no lines across the lens (gate 26, the Vireo on MINIMAL).
    if ((pane.kind === GLASS_KINDS.laminated || cover) && bestTriangle >= 0) {
      const islands = islandsOf(geometry), sum = islands.normals.get(islands.of[bestTriangle]);
      if (sum?.lengthSq() > 0) {
        closest.copy(sum).normalize();
        normal.copy(closest.dot(normal) < 0 ? closest.negate() : closest);
      }
    }
    const severity = lamp || acrylic ? Math.max(0.85, Math.min(1, depth / 0.12)) : Math.min(1, Math.max(0.25, depth / 0.12));
    seed = (seed * 1103515245 + 12345) >>> 0;
    for (const copy of pane.copies) {
      crackGlass(copy, {
        point: local.toArray(), normal: normal.toArray(), severity, seed: seed % 9973, tier, kind: pane.kind, span,
        opaque: !copy.transparent && !(copy.transmission > 0),
      });
    }
    // Every tier drops a tempered pane; a tier without shards (MINIMAL) drops it without cubes. Left crazed in its frame, MINIMAL's
    // shatter never read (blind review 12).
    if (pane.kind === GLASS_KINDS.tempered && !pane.scheduled) {
      pane.scheduled = true;
      pending.push({ mesh, at: now() + BURST_DELAY_MS[0] + Math.random() * (BURST_DELAY_MS[1] - BURST_DELAY_MS[0]) });
    }
    return true;
  }

  function tick() {
    if (disposed) return;
    const time = now();
    // The car's speed, so the cubes leave with it rather than stopping dead in the air.
    root.getWorldPosition(world);
    if (lastAt >= 0 && time > lastAt) velocity.subVectors(world, last).multiplyScalar(1000 / Math.max(8, time - lastAt));
    last.copy(world);
    lastAt = time;
    for (let i = pending.length - 1; i >= 0; i--) {
      const { mesh, at } = pending[i];
      if (time < at) continue;
      pending.splice(i, 1);
      if (!mesh.visible || !mesh.parent) continue;
      if (bursts && (tier?.shards ?? 0) > 0) {
        const ground = groundY ? groundY(mesh) : box.setFromObject(root).min.y;
        bursts.burst(mesh, { count: tier.shards, velocity: velocity.toArray(), ground });
        const cubes = bursts.sill?.(mesh, Math.min(24, Math.round(tier.shards / 6)));
        if (cubes) sillCubes.push(cubes);
      }
      mesh.visible = false;
      hidden.add(mesh);
    }
  }

  return {
    paint,
    tick,
    get panes() { return panes.size; },
    get pending() { return pending.length; },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const mesh of hidden) mesh.visible = true;
      for (const cubes of sillCubes) bursts.dropSill?.(cubes);
      sillCubes.length = 0;
      for (const { copies } of panes.values()) for (const copy of copies) copy.dispose();
      hidden.clear();
      panes.clear();
      pending.length = 0;
    },
  };
}
