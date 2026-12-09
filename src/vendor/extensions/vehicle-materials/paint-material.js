// The car-paint patch: one onBeforeCompile layer for every vehicle body material (paint, plastic cladding, a wrapped panel), on top of
// three's MeshPhysicalMaterial / MeshStandardMaterial. Everything it adds is a uniform, so a finish, a tier, a car's wear field, its
// dirt and its livery change without compiling; the patch itself is one program key per base program (finishes.js: coat, pearl, bare).
//
// What it draws, all from UV1 (uv1.js) where a mesh has one:
//   flake    metallic flakes: a sparkle of tilted micro-facets in the base layer, faded to its mean once a pixel spans several flakes
//   peel     clear-coat orange peel: a faint long-wave ripple in the coat's reflection, close up only
//   wear     the scratch field (wear-paint.js) drawn as fine lines, gouges through to primer and bare metal, and a scuffed haze; the
//            lines are laid out across the stroke in metres (the field's phase), so they run straight over triangles and seams
//   crash    scrapes and cracked paint where the body crumpled, from the `crumple` vertex attribute vehicle-damage's crumple.js fills
//            (x the crush facing the hit, y how sharply it is bent), so they sit in the dent and bend with it
//   grime    the model's AO/affinity map (R ambient occlusion, G dirt, B mud) times the car's dirt and mud levels, broken up by noise
//   livery   a per-car RGBA texture in UV1: a wrap, a two-tone split, decals
//   sky      without an environment map (OpenCity has none) metals and the clear coat reflect a small analytic sky instead of black;
//            documented as the stand-in for the reflection work of the A3e revisit, and compiled out as soon as a scene has an envMap
// A mesh without UV1 (a far LOD, a part outside the wear set) reads a constant UV, so every UV1 feature checks for a varying UV first.

export const PAINT_PROGRAM_KEY = 'oc-vm-paint-1';
export const PAINT_KINDS = Object.freeze({ paint: 0, plastic: 1 });

const VERTEX_DECLARE = `
  #ifndef USE_UV1
    attribute vec2 uv1;
  #endif
  varying vec2 vOcUv1;
  attribute vec2 crumple;
  varying vec2 vOcCrumple;
  varying vec3 vOcCrashP;`;
const VERTEX_BODY = `
  vOcUv1 = uv1;
  vOcCrumple = crumple;
  vOcCrashP = transformed;`;

const FRAGMENT_DECLARE = `
  uniform sampler2D uOcField;
  uniform sampler2D uOcGrime;
  uniform sampler2D uOcLivery;
  uniform vec4 uOcModel;     // per model: x metres per UV1 unit, y grime map on, z its R is a full AO (else the shelter term)
  uniform vec4 uOcWear;      // x field on (never on plastic: wear.js), y detail, z kind (0 paint, 1 plastic), w the phase period (m)
  uniform vec4 uOcFinish;    // x flake, y flake scale, z orange peel, w livery on
  uniform vec4 uOcDirt;      // x dirt level, y mud level, z breakup on
  uniform vec4 uOcFlop;      // rgb what the base colour turns to at grazing angles, w how far (metallic flop, pearl shift)
  uniform vec4 uOcSkyZenith; // rgb zenith radiance, w sky fill on
  uniform vec3 uOcSkyHorizon;
  uniform vec3 uOcSkyGround;
  uniform vec2 uOcSkyShare;  // x the base layer's share of the sky under a clear coat, y the clear coat's
  varying vec2 vOcUv1;
  varying vec2 vOcCrumple;
  varying vec3 vOcCrashP;
  float ocCoat, ocPrimer, ocMetal, ocDark, ocHaze, ocAO, ocDirtAmt, ocMudAmt, ocFlakeOn;
  vec2 ocTilt, ocP, ocDpx, ocDpy, ocPh, ocAcrossDir;
  float ocAcross, ocAcrossFw, ocLineOn, ocPixM;
  vec3 ocFlakeTilt, ocFlakeN;
  float ocHasUv;
  uvec3 ocHash(uvec3 v) {
    v = v * 1664525u + 1013904223u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    v ^= v >> 16u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    return v;
  }
  float ocUnit(uint h) { return float(h >> 8u) * (1.0 / 16777216.0); }
  // The trip count of a loop whose body is too big to copy: n, but through a uniform (metres per UV unit, never negative), so the
  // shader compiler cannot unroll it. D3D11's compiler (FXC, under ANGLE on Windows) inlines and optimises every call of every
  // function; with the wear lines, the dirt and the peel each written out per call, one paint program took 3-5 s to compile on a
  // cold start (stock physical paint: 0.1 s), and a city's worth of paint variants held the warm-up past a minute. Each repeated
  // call below is one loop body instead. Same maths, same image.
  int ocLoops(int n) { return n + int(min(uOcModel.x, 0.0)); }
  // A texture read through a cubic B-spline from four bilinear taps (Sigg and Hadwiger 2005). Thresholds of a bilinear read kink at
  // every texel edge (small squares round each scratch, stair-steps along the edge of the mud); the spline keeps them round. The
  // maps have no mipmaps worth reading here, so the taps take level 0 explicitly: no derivatives in divergent flow.
  vec4 ocCubic(sampler2D map, vec2 uv) {
    vec2 size = vec2(textureSize(map, 0)), st = uv * size - 0.5, i = floor(st), f = st - i;
    vec2 f2 = f * f, f3 = f2 * f;
    vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0, w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
    vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0, w3 = f3 / 6.0;
    vec2 g0 = w0 + w1, g1 = w2 + w3;
    vec2 h0 = (i - 0.5 + w1 / g0) / size, h1 = (i + 1.5 + w3 / g1) / size;
    return g0.y * (g0.x * textureLod(map, h0, 0.0) + g1.x * textureLod(map, vec2(h1.x, h0.y), 0.0))
      + g1.y * (g0.x * textureLod(map, vec2(h0.x, h1.y), 0.0) + g1.x * textureLod(map, h1, 0.0));
  }
  // The wear field: clean paint, the common case, pays one tap; a mark takes the spline.
  vec4 ocFieldAt(vec2 uv) {
    vec4 m = textureLod(uOcField, uv, 0.0);
    return m.r + m.g < 0.002 ? m : ocCubic(uOcField, uv);
  }
  float ocNoise(vec2 x, uint salt) {
    vec2 i = floor(x), f = x - i;
    f = f * f * (3.0 - 2.0 * f);
    uvec2 k = uvec2(ivec2(i) + 32768);
    float n00 = ocUnit(ocHash(uvec3(k, salt)).x), n10 = ocUnit(ocHash(uvec3(k + uvec2(1u, 0u), salt)).x);
    float n01 = ocUnit(ocHash(uvec3(k + uvec2(0u, 1u), salt)).x), n11 = ocUnit(ocHash(uvec3(k + uvec2(1u, 1u), salt)).x);
    return mix(mix(n00, n10, f.x), mix(n01, n11, f.x), f.y);
  }
  // 3D value noise (the crash marks, in the mesh frame).
  float ocNoise3(vec3 x, uint salt) {
    vec3 i = floor(x), f = x - i;
    f = f * f * (3.0 - 2.0 * f);
    uvec3 k = uvec3(ivec3(i) + 32768) + uvec3(0u, 0u, salt * 7919u);
    float n000 = ocUnit(ocHash(k).x), n100 = ocUnit(ocHash(k + uvec3(1u, 0u, 0u)).x);
    float n010 = ocUnit(ocHash(k + uvec3(0u, 1u, 0u)).x), n110 = ocUnit(ocHash(k + uvec3(1u, 1u, 0u)).x);
    float n001 = ocUnit(ocHash(k + uvec3(0u, 0u, 1u)).x), n101 = ocUnit(ocHash(k + uvec3(1u, 0u, 1u)).x);
    float n011 = ocUnit(ocHash(k + uvec3(0u, 1u, 1u)).x), n111 = ocUnit(ocHash(k + uvec3(1u, 1u, 1u)).x);
    return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y), mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
  }
  // Value noise with its gradient (for the orange peel).
  vec3 ocNoiseGrad(vec2 x, uint salt) {
    vec2 i = floor(x), f = x - i;
    vec2 u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
    uvec2 k = uvec2(ivec2(i) + 32768);
    float a = ocUnit(ocHash(uvec3(k, salt)).x), b = ocUnit(ocHash(uvec3(k + uvec2(1u, 0u), salt)).x);
    float c = ocUnit(ocHash(uvec3(k + uvec2(0u, 1u), salt)).x), d = ocUnit(ocHash(uvec3(k + uvec2(1u, 1u), salt)).x);
    return vec3(a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y,
      du * vec2(b - a + (a - b - c + d) * u.y, c - a + (a - b - c + d) * u.x));
  }
  // One family of parallel lines across the stroke coordinate "acr" (metres, from the field's phase; fw its change over a pixel):
  // spacing between line cells, runs the mean length of a line's unbroken runs, presence the share of cells that hold a line,
  // width the line width as a share of the spacing. A noise of the surface position (offset per line, so neighbours break apart)
  // sets the line's width along it: nothing where it is low, swelling to full where it is high, so every run tapers to a point at
  // both ends. (A step there cut square ends: thick bright bars with hard ends, read as a stretched mask in the blind review.)
  float ocLines(float acr, float fw, float spacing, float runs, float presence, float width, float rag, uint salt,
      out float depth, out float across, out float halo, out float crisp) {
    float cell = floor(acr / spacing);
    uint c = uint(int(cell) + 4096);
    uvec3 a = ocHash(uvec3(c, salt, 17u));
    uvec3 b = ocHash(uvec3(c, salt, 29u));
    depth = ocUnit(b.x);
    float gap = ocNoise(ocP / (runs * (0.6 + 0.8 * ocUnit(b.y))) + vec2(ocUnit(b.z), ocUnit(a.z)) * 89.0, salt + 101u);
    float w0 = spacing * width * (0.35 + 0.65 * ocUnit(a.z));
    // A line tapers out where its stroke thins (its own threshold on the presence), so its end is a point, not a cut: lines that all
    // stopped at one contour stacked their ends into a stair along the mark's edge in blind review 7.
    float live = smoothstep(ocUnit(a.x) - 0.04, ocUnit(a.x) + 0.16, presence);
    // A gouge ("rag" 1) is torn, not drawn: an even width, chipped along its edges (a ~1 cm noise), that tapers only at the ends of
    // its run. Swelling and thinning with the run noise it was a row of smooth, pointed lozenges, read as chrome trim in blind
    // review 10.
    float taper = mix(smoothstep(0.12, 0.42, gap), smoothstep(0.1, 0.2, gap), rag);
    float chip = rag > 0.0 ? 1.0 - rag * 0.5 + rag * 0.8 * ocNoise(ocP * 95.0 + vec2(ocUnit(a.y), ocUnit(b.x)) * 61.0, salt + 7u) : 1.0;
    float w = w0 * taper * chip * live;
    float dist = acr - cell * spacing - mix(w0, spacing - w0, ocUnit(a.y));
    across = clamp(dist / max(w * 0.5, 1e-6), -1.0, 1.0);
    float line = clamp((w * 0.5 + fw * 0.5 - abs(dist)) / fw, 0.0, 1.0) * min(1.0, w / fw) * live;
    float wide = clamp((w * 1.7 + fw * 0.5 - abs(dist)) / fw, 0.0, 1.0) * min(1.0, w * 3.4 / fw) * live;
    float far = smoothstep(0.35, 1.4, fw / spacing);
    float mean = presence * 0.5 * width * 0.68;
    crisp = smoothstep(1.5, 4.0, w / fw) * (1.0 - far);
    halo = mix(wide, mean * 3.4, far);
    return mix(line, mean, far);
  }
  // The two line families: fine clear-coat lines (some through to primer), then deep gouges. One loop body (see ocLoops). Grooves
  // tilt the normal across the line (ocAcrossDir, UV1 metres). Fine lines fade with the scuff, so a mark's thin edge holds a few
  // faint lines, not full-strength ones (they spread the band). A gouge is a groove: a bare-metal floor that mirrors the street
  // (dark, with a bright edge where the tilted wall catches the sky), primer walls, the far wall in shadow and a dirty edge round it.
  // A firm mark's gouges come through often (1.3 of its gouge share; at 0.6 nearly every mark read as clear-coat white, blind
  // review 7). Gouges sit a 28 mm cell apart, 4-11 mm wide: at 14 mm (1.5-5 mm wide) a gash was a comb of thin tan lines that read
  // as more scratches, not as cuts to primer and metal, and from a few metres they fell back to their faint mean (blind review 8).
  // At 4-11 mm, every cell holding one, with a bright metal floor half their width, a gash was a stamp of silver lozenges (blind
  // review 10): now 2.5-7 mm, about half the cells, runs twice as long, the metal a narrow dull strip down a grey primer groove.
  // Where a mark gouges, its fine lines thin out, so the cuts are what it shows rather than one more pale patch.
  void ocLineFamilies(float scuff, float gouge) {
    int families = ocLoops(2);
    for (int family = 0; family < families; family++) {
      bool fine = family == 0;
      float depth, across, halo, crisp;
      float line = ocLines(ocAcross, ocAcrossFw, fine ? 0.004 : 0.028, fine ? 0.22 : 0.32,
        (fine ? smoothstep(0.05, 0.65, scuff) * (1.0 - 0.5 * smoothstep(0.25, 0.7, gouge)) : min(1.0, gouge * 1.3) * 0.55) * ocLineOn,
        fine ? 0.42 : 0.26, fine ? 0.0 : 1.0, fine ? 64u : 71u, depth, across, halo, crisp);
      if (fine) {
        line *= smoothstep(0.03, 0.3, scuff);
        float primer = step(1.0 - scuff * 0.35, depth);
        ocCoat = max(ocCoat, line * (1.0 - primer));
        ocPrimer = max(ocPrimer, line * primer * 0.85);
        ocTilt += ocAcrossDir * across * line * crisp * 0.35;
      } else {
        float core = mix(1.0 - smoothstep(0.12, 0.34, abs(across)), 0.25, 1.0 - crisp) * step(0.3, depth);
        ocMetal = max(ocMetal, line * core);
        ocPrimer = max(ocPrimer, line * (1.0 - core));
        float wall = mix(smoothstep(0.1, 0.8, across), 0.3, 1.0 - crisp);
        ocDark = max(ocDark, max(line * (1.0 - core) * wall, halo * (1.0 - line) * min(1.0, gouge * 1.5) * 0.5));
        ocTilt += ocAcrossDir * across * line * crisp * 0.9;
      }
    }
  }
  // The pressure and streak noise of a scuff (x press, y streak). The press is a slow patchiness of the surface. The streaks run
  // along the lines: a noise of the phase (a point on a circle, so it wraps with the phase) shifted by a slow surface coordinate,
  // fast across the lines and slow along them.
  vec2 ocStreaks() {
    vec3 octave = vec3(0.5);
    float along = dot(ocP, vec2(2.1, 2.9));
    int octaves = ocLoops(uOcWear.y > 0.5 ? 3 : 2);
    for (int k = 0; k < octaves; k++) {
      // Cells per period: 70 or 300 per metre across the lines, so the circle's radius is that times the period over 2 pi.
      float radius = uOcWear.w * (k == 1 ? 11.14 : 47.75);
      vec2 at = k == 0 ? ocP * 4.0 : ocPh * radius + along * (k == 1 ? 1.0 : 2.0);
      float value = ocNoise(at, k == 0 ? 9u : k == 1 ? 3u : 5u);
      if (k == 0) octave.x = value; else if (k == 1) octave.y = value; else octave.z = value;
    }
    float fwP = max(length(ocDpx), length(ocDpy));
    float press = mix(smoothstep(0.2, 0.8, octave.x), 0.5, smoothstep(0.06, 0.2, fwP));
    float streak = mix(octave.y, 0.5, max(smoothstep(0.004, 0.02, ocAcrossFw), 1.0 - ocLineOn));
    if (uOcWear.y > 0.5) streak = streak * 0.6 + 0.4 * mix(octave.z, 0.5, max(smoothstep(0.001, 0.005, ocAcrossFw), 1.0 - ocLineOn));
    return vec2(press, streak);
  }
  // The wear field at this pixel, as line coverages (ocCoat fine clear-coat lines, ocPrimer, ocMetal, ocDark edges, ocHaze).
  void ocWear(vec4 m) {
    float scuff = m.r, gouge = m.g;
    if (uOcWear.x < 0.5 || ocHasUv < 0.5 || scuff + gouge < 0.004) return;
    vec2 noise = ocStreaks();
    scuff *= mix(0.4, 1.0, noise.x);
    ocLineFamilies(scuff, gouge);
    // Close up, where the lines resolve, the haze sits in the mark's core: spread to its thin edge it drew a pale halo round the lines
    // (blind review 7). From a few metres (pixels over ~3 mm) the haze is the mark, so it covers the whole scuff again. The distance
    // is the pixel's size across the view, not the lines' filter width: a door's edge turned into the gap is seen edge-on, where
    // the lines blur at any distance, and the whole scuff's haze there stood as a pale bar up the gap (blind review 8).
    // The streaks shade the haze but never gate it: thresholded against the scuff, only the brighter streaks reached into a mark's
    // thin edge, each stopped at its own contour, and where the edge drifted across the lines their ends stacked into a stair
    // (blind review 12). Scaled instead, every streak fades out with the scuff.
    float ocCore = mix(smoothstep(0.2, 0.8, scuff), scuff, smoothstep(0.001, 0.003, ocPixM));
    ocHaze = ocCore * mix(0.3, 1.0, smoothstep(0.1, 0.8, noise.y + 0.15));
  }
  // Crash marks where the body crumpled. vehicle-damage crumple.js fills the "crumple" attribute (x the crush a spot took on a face
  // turned into the hit, 1 at 25 cm; y how sharply the surface there is bent beyond its shape at rest, 1 at ~57 degrees): they are in the mesh, so
  // they bend with the dent and cannot float off it (blind review 10: strokes laid on the whole panel ran straight across a folded
  // wing, and crumpled noses had no marks at all). Most crumpled paint stays on. The face that hit slid along what it hit: its clear
  // coat is dulled and scraped in fine lines across the body's up axis, and a few lines in four gouge through to primer, with a
  // bare-metal core where it was crushed furthest; coarser torn grooves there and along a sharp
  // crease read from play distance. The dulling is even, frayed only at its edge: ground in long streaks it read as
  // a smear on a shoved wing, and stripped of its clear coat a crushed nose caught the sky in pale patches (blind review 11). Along a sharp fold the clear coat crazes into fine cracks and
  // whitens. Plastic whitens where it bent and scuffs pale where it hit. Round chips and flakes laid on noise read as camouflage
  // however few and however clustered (gates 19q-19s); the scrapes are what the look target's parking damage shows.
  // The noise is 3D in the mesh frame (mesh Y is up: the glTF convention, true of every painted mesh of the six cars): UV1 is
  // stretched where the body folded, and noise laid in it read as streaks and blocks (gate 19q). No derivatives in here (the branch
  // is per pixel): the filter widths come from ocPixM.
  // A line's coverage of this pixel: half its width and the distance to its middle in metres, px the pixel's size. A line thinner
  // than the pixel is as faint as it is thin.
  float ocThin(float halfWidth, float gap, float px) {
    return clamp((halfWidth + px * 0.5 - gap) / px, 0.0, 1.0) * min(1.0, halfWidth * 2.0 / px);
  }
  void ocCrash() {
    vec2 c = vOcCrumple;
    if (c.x + c.y < 0.02) return;
    float fold = smoothstep(0.25, 0.85, c.y);
    float px = max(ocPixM, 1e-5);
    // Five octaves as one loop body (see ocLoops): scuff streaks (25 cm along, 2.5 cm across), the 1.7 cm grain that frays them, 5 mm
    // crazing, and each scrape line's and each gouge row's own noise along its length (its row is the line's index: one 1D noise per
    // line). Each with how far it has faded: a feature under ~3 pixels draws its mean coverage instead. Without the detail tier only
    // the streaks.
    vec4 v = vec4(0.5), fade = vec4(1.0);
    float g = 0.5, fadeG = 1.0;
    float s = 0.0, id = 0.0, sg = 0.0, idg = 0.0;
    int octaves = ocLoops(uOcWear.y > 0.5 ? 5 : 1);
    for (int k = 0; k < octaves; k++) {
      vec3 scale = k == 0 ? vec3(4.0, 40.0, 4.0) : k == 1 ? vec3(60.0) : k == 2 ? vec3(200.0) : k == 3 ? vec3(7.0, 0.0, 7.0)
        : vec3(4.0, 0.0, 4.0);
      // Scrape lines run on a 4 mm pitch up the panel and gouges on a 28 mm one, wobbling a little with the streaks.
      if (k == 3) { s = vOcCrashP.y * 250.0 + (v.x - 0.5) * 2.0; id = floor(s); }
      if (k == 4) { sg = vOcCrashP.y * 36.0 + (v.x - 0.5) * 0.5; idg = floor(sg); }
      float value = ocNoise3(vOcCrashP * scale + vec3(0.0, k == 4 ? idg : id, 0.0), 51u + uint(k));
      // The grain fades sooner: value noise at four pixels a cell drew as blocky mottle (gate 21). The gouge rows hold on longer:
      // each row is a line, not a noise, and a line of a pixel still reads.
      float pitch = k == 3 ? 250.0 : k == 4 ? 36.0 : scale.y;
      float faded = k == 1 ? smoothstep(0.12, 0.35, px * pitch) : k == 4 ? smoothstep(0.3, 0.6, px * pitch) : smoothstep(0.2, 0.5, px * pitch);
      if (k == 0) { v.x = value; fade.x = faded; } else if (k == 1) { v.y = value; fade.y = faded; }
      else if (k == 2) { v.z = value; fade.z = faded; } else if (k == 3) { v.w = value; fade.w = faded; } else { g = value; fadeG = faded; }
    }
    float patches = mix(v.x, 0.5, fade.x);
    // The 1.7 cm grain frays only the edge of the face that hit, so it never follows the mesh's triangles (a coarse bumper drew it
    // as straight-edged polygons: blind review 11). Inside, the dulling is even and grows gently with the crush: graded by the
    // grain, a whole shoved wing read as hammered, mottled paint (gate 21).
    float grain = mix(v.y, 0.5, fade.y);
    float contact = smoothstep(0.1, 0.24, c.x + (grain - 0.5) * 0.16);
    float scuff = contact * mix(0.4, 0.55, smoothstep(0.25, 0.8, c.x));
    float deep = contact * smoothstep(0.4, 1.0, c.x);
    // Each line its own hash: six in ten scrape the clear coat (0.15-0.4 mm half widths), and a quarter of the lines gouge to primer
    // where it was crushed deep (0.6-1.3 mm, a pale halo round a grey core), half of the gouges with a bare-metal centre at the deepest
    // crush; the harder the crush, the more of both (up to 85 % and 40 %), so the face that took the hit reads ground from a few
    // metres (gate 19t: a crushed nose under a light haze looked barely touched). Where the lines fade, their mean coverage.
    uvec3 h = ocHash(uvec3(uint(int(id) + 32768), 91u, 5u));
    float h1 = ocUnit(h.x), h2 = ocUnit(h.y);
    float gap = abs(s - id - 0.5) / 250.0;
    float on = h1 < mix(0.6, 0.85, deep) ? smoothstep(0.42, 0.5, v.w) * smoothstep(0.3, 0.45, patches) : 0.0;
    float gouged = h1 < mix(0.25, 0.4, deep) ? deep : 0.0;
    float halfWidth = mix(mix(0.00015, 0.0004, h2), mix(0.0006, 0.0013, h2), gouged);
    float scrape = contact * mix(on * ocThin(halfWidth, gap, px), mix(0.037, 0.11, deep), fade.w);
    float gouge = mix(gouged * on * ocThin(halfWidth * 0.7, gap, px), deep * 0.05, fade.w);
    float bare = (1.0 - fade.w) * gouged * on * step(0.4, h2) * smoothstep(0.75, 1.0, c.x) * ocThin(halfWidth * 0.35, gap, px);
    // Where it was crushed hardest the clear coat is cut a little all over, at any distance: the lines alone fade to a faint mean
    // from a few metres, and the Vireo's crushed nose read as untouched paint (gate 19u). Ground in the streaks it read as
    // camouflage bricks (gate 19v), and as a smear on the Aster's shoved wing at 0.3 (blind review 11).
    float abrade = deep * 0.12;
    // Crazing along a fold: 0.6 mm cracks on the noise's mid line (its distance in metres: the value over its mean slope).
    float craze = fold * mix(ocThin(0.0003, abs(v.z - 0.5) / (200.0 * 0.9), px), 0.15, fade.z);
    // Coarse gouges where the crush was deep or the panel folded sharply: torn grooves 3-7 mm wide on a 28 mm pitch, in runs of
    // ~25 cm, to primer, with a dull steel core in the wider half where it was crushed. The fine lines alone fade to a faint mean
    // from a few metres, and blind review 12 found the crumpled panels unmarked at play distance; a groove this wide still draws a
    // pixel there. A crease takes the same torn lines, never flakes: paint cracked off in grain-sized flakes read as camouflage
    // over a folded wing (gate 23).
    uvec3 hg = ocHash(uvec3(uint(int(idg) + 32768), 93u, 7u));
    float gapG = abs(sg - idg - 0.5) / 36.0;
    float halfG = mix(0.0015, 0.0035, ocUnit(hg.y)) * mix(0.4, 1.0, smoothstep(0.46, 0.7, g));
    float tear = max(deep, smoothstep(0.55, 0.95, c.y + (grain - 0.5) * 0.1) * 0.5);
    float onG = ocUnit(hg.x) < 0.55 * tear ? smoothstep(0.44, 0.52, g) : 0.0;
    float groove = mix(onG * ocThin(halfG, gapG, px), tear * 0.04, fadeG);
    float steel = (1.0 - fadeG) * onG * step(0.5, ocUnit(hg.y)) * smoothstep(0.6, 1.0, c.x) * ocThin(halfG * 0.35, gapG, px);
    if (uOcWear.z > 0.5) {
      ocHaze = max(ocHaze, max(scuff * 1.4, fold * 0.8));
      ocCoat = max(ocCoat, max(max(scrape, abrade), max(craze * 0.5, groove * 0.8)));
      return;
    }
    ocHaze = max(ocHaze, max(scuff * (0.85 + 0.15 * deep), fold * 0.4));
    ocCoat = max(ocCoat, max(scrape, abrade));
    ocPrimer = max(ocPrimer, max(gouge, groove));
    ocMetal = max(ocMetal, max(bare, steel));
    ocDark = max(ocDark, craze * 0.55);
  }
  // A view-space tangent frame of UV1 in metres (the cotangent frame of three's perturbNormal2Arb).
  void ocFrame(vec3 n, out vec3 T, out vec3 B) {
    vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition);
    vec3 q1perp = cross(q1, n), q0perp = cross(n, q0);
    T = q1perp * ocDpx.x + q0perp * ocDpy.x;
    B = q1perp * ocDpx.y + q0perp * ocDpy.y;
    float det = max(dot(T, T), dot(B, B));
    float scale = det == 0.0 ? 0.0 : inversesqrt(det);
    T *= scale; B *= scale;
  }
  // The analytic sky a reflection sees when the scene has no environment map. From the zenith down: the sky, brightest towards
  // the horizon; a skyline of buildings and trees, darker than the sky, up to "edge" (d.y); then the dark band of far ground and
  // the near ground towards the nadir, all blurred by roughness. The sharp edge where the sky meets the skyline is the highlight
  // line a clear coat draws across a curved panel and what makes chrome read as chrome; a side panel mirrors the skyline, so it
  // keeps a deep colour instead of mirroring a bright horizon all over (a milky veil). World-space direction.
  // "city" 0 is an open skyline (low and fairly bright, ~9 degrees): what the flakes and chrome see. "city" 1 is a street of
  // buildings up to ~25 degrees, in shade: what the clear coat sees (see SKY below).
  vec3 ocSky(vec3 d, float roughness, float edge, float city) {
    // What only a mirror resolves (chrome, not paint): the open skyline is dark blocks of roofs and trees at their own heights
    // round the horizon under a bright sky, and the ground runs from a thin haze at the horizon to the car's own shade below it,
    // all sharp. A city's fill sky is nearly white (OpenCity's hemisphere), so chrome mirroring it as it is read as pale grey paint
    // in the blind review: a mirror needs the sky's contrast, so it gets a deeper, bluer zenith and darker blocks and ground.
    float mirror = (1.0 - city) * (1.0 - smoothstep(0.08, 0.25, roughness));
    // The street's roofline is soft (0.05 wider): sharp, it traced the uneven normals of a broad, gently curved panel as patches
    // (a mottled hood, a lumpy tailgate: blind review 13). A tight curve (a sill, a shoulder) still sweeps it into a crisp line.
    float w = mix(0.015 + 0.05 * city + roughness * 0.9, 0.012 + roughness * 0.35, mirror);
    float ocAz = atan(d.z, d.x);
    // Where a curved face sweeps the reflection through a block or more per pixel (a bumper's corner) the blocks and their ripple
    // fade to their mean: drawn as they are, they aliased into a comb of dark streaks (gate 23). The wrap at -x is one pixel of mean.
    float ocAzFade = smoothstep(0.25, 0.8, fwidth(ocAz) * 10.0);
    // Value noise along the horizon, eased from one cell's height and shade to the next: stepped per cell, a flat chrome door
    // showed each step as a hard vertical seam (blind review 13).
    float ocAzCell = ocAz * 10.0 + 64.0;
    uint ocAzAt = uint(int(floor(ocAzCell)));
    float block = mix(ocUnit(ocHash(uvec3(ocAzAt, 7u, 3u)).x), ocUnit(ocHash(uvec3(ocAzAt + 1u, 7u, 3u)).x),
      smoothstep(0.0, 1.0, fract(ocAzCell)));
    block = mix(block, 0.5, ocAzFade);
    float skyEdge = edge;
    // The blocks vary gently in height, with a ripple across each top (roof lines and tree crowns): tall, flat-topped blocks read as
    // grey rectangles pasted into the chrome (blind review 7).
    // Low (3 to 9 degrees): a door leaning in mirrors the open sky above it, and a skyline as tall as the coat's street filled
    // the upper door with blocks (blind review 12).
    edge *= mix(1.0, (0.35 + 0.6 * block) * (0.85 + 0.15 * (1.0 - ocAzFade) * sin(ocAz * 61.0 + block * 6.3)), mirror);
    vec3 zenith = mix(uOcSkyZenith.rgb, uOcSkyZenith.rgb * vec3(0.55, 0.72, 1.05), mirror);
    // The sky brightens towards the horizon from the mean skyline, not each block's own top: per block, it laid pale vertical
    // bands over a chrome door's sky (gate 23).
    float skyFrom = mix(edge, skyEdge * 0.65, mirror);
    vec3 sky = mix(uOcSkyHorizon * (1.0 + 0.2 * mirror), zenith, smoothstep(skyFrom, skyFrom + 0.44 + roughness, d.y));
    // The coat's street is in deep shade: brighter (0.5), a hood mirrored it as a grey film at play distance (blind review 7).
    vec3 skyline = mix(mix(uOcSkyGround, uOcSkyHorizon, 0.35) * 0.75, mix(uOcSkyGround, uOcSkyHorizon, 0.15) * 0.3, city);
    // A mirror's skyline and street are neutral: the hemisphere's brown ground mirrored over a whole flat door read as taupe paint
    // (blind review 7). The blocks differ in shade as well as height, so a flat panel shows facades side by side.
    vec3 street = mix(uOcSkyGround, vec3(dot(uOcSkyGround, vec3(0.2126, 0.7152, 0.0722))), 0.7);
    // Facades differ in shade by less than 2:1: from 0.2 to 0.8, side by side they read as hard bright and dark bars (blind review 12).
    skyline = mix(skyline, mix(street, uOcSkyHorizon, 0.25) * (0.38 + 0.3 * block), mirror);
    vec3 above = mix(skyline, sky, smoothstep(edge - w, edge + w, d.y));
    float down = -d.y;
    vec3 band = mix(uOcSkyGround * 0.45, mix(uOcSkyGround, uOcSkyHorizon, 0.6), mirror);
    vec3 below = mix(mix(skyline, band, smoothstep(0.0, 0.06 + roughness, down)), uOcSkyGround,
      smoothstep(0.12, 0.5 + roughness, down));
    // A mirror: the haze is a thin line at the horizon, then the street, darkening from the far haze to the car's own shade below,
    // so a flat door mirrors a gradient, not one flat grey.
    vec3 mirrored = mix(uOcSkyHorizon * 0.9, street * 0.75, smoothstep(0.0, 0.05, down));
    below = mix(below, mirrored * (1.0 - 0.7 * smoothstep(0.05, 0.6, down)), mirror);
    return mix(below, above, smoothstep(-w, w, d.y));
  }`;

// After the base colour (map and vertex colours): livery, wear lines, dirt and mud.
const COLOR = `
  #include <color_fragment>
  ocCoat = 0.0; ocPrimer = 0.0; ocMetal = 0.0; ocDark = 0.0; ocHaze = 0.0; ocTilt = vec2(0.0);
  ocP = vOcUv1 * uOcModel.x;
  ocDpx = dFdx(ocP); ocDpy = dFdy(ocP);
  // A pixel's size in metres across the view at this depth (the turn of the view ray over a pixel, times the distance).
  ocPixM = length(vViewPosition) * length(dFdx(normalize(vViewPosition)));
  ocHasUv = step(1e-12, dot(ocDpx, ocDpx) + dot(ocDpy, ocDpy)) * step(1e-6, uOcModel.x);
  // Most of a fleet has no wear field, no livery and (on MINIMAL, or before its bake lands) no grime map: those reads and the
  // phase maths sit behind their material's own switch, so a plain car pays for none of them. The switches are uniforms, so the
  // flow stays uniform and the derivatives inside stay valid.
  vec4 ocField = vec4(0.0, 0.0, 0.5, 0.5);
  vec4 ocGrime = vec4(1.0, 0.43, 0.16, 1.0);
  ocPh = vec2(1.0, 0.0); ocLineOn = 0.0; ocAcross = 0.0; ocAcrossFw = 1.0; ocAcrossDir = vec2(0.0);
  // An affinity-only map (MINIMAL: uOcModel.z 0) is smooth, so one bilinear read; a map with AO is read bicubic.
  if (uOcModel.y > 0.5) ocGrime = uOcModel.z > 0.5 ? ocCubic(uOcGrime, vOcUv1) : texture2D(uOcGrime, vOcUv1);
  if (uOcWear.x > 0.5) {
    ocField = ocFieldAt(vOcUv1);
    // The stroke coordinate across the lines, from the field's phase, in [0, period): the period is a whole number of line cells,
    // so the wrap falls between two lines. Its change over a pixel (unwrapped) gives the line filter width, and its gradient in UV1
    // metres the direction across the lines.
    float ocPeriod = max(uOcWear.w, 1e-3);
    ocPh = ocField.ba * 2.0 - 1.0;
    // The phase's length is the painter's confidence: 0 where the phase turned too fast per texel to filter; lines need it.
    float ocPhLen = length(ocPh);
    ocLineOn = smoothstep(0.3, 0.7, ocPhLen);
    ocPh /= max(ocPhLen, 1e-3);
    ocAcross = fract(atan(ocPh.y, ocPh.x) * 0.15915494 + 1.0) * ocPeriod;
    float ocAx = dFdx(ocAcross), ocAy = dFdy(ocAcross);
    ocAx -= ocPeriod * floor(ocAx / ocPeriod + 0.5);
    ocAy -= ocPeriod * floor(ocAy / ocPeriod + 0.5);
    ocAcrossFw = abs(ocAx) + abs(ocAy) + 1e-6;
    float ocDet = ocDpx.x * ocDpy.y - ocDpx.y * ocDpy.x;
    vec2 ocG = vec2(ocDpy.y * ocAx - ocDpx.y * ocAy, ocDpx.x * ocAy - ocDpy.x * ocAx) / (abs(ocDet) > 1e-14 ? ocDet : 1e-14);
    ocAcrossDir = dot(ocG, ocG) > 1e-12 ? normalize(ocG) : vec2(0.0);
  }
  {
    // The livery texture is premultiplied sRGB, stored raw (livery.js), so filtering at an edge blends towards the paint, not to
    // black. It is decoded here, after the filter: unpremultiply, sRGB to linear, premultiply. A straight mix (and a decode per
    // texel before filtering) darkened every mask edge and decal rim into a grey line.
    if (uOcFinish.w > 0.0) {
      vec4 ocLivery = texture2D(uOcLivery, vOcUv1);
      // Magnified (a livery texel over more than a pixel), the filtered alpha of a decal rim or mask edge ramps over several pixels
      // and reads blurred. Steepen the ramp to about a pixel; the colour inside is untouched (premultiplied: rgb follows alpha).
      vec2 ocLiverySize = vec2(textureSize(uOcLivery, 0));
      float ocTexels = max(length(dFdx(vOcUv1) * ocLiverySize), length(dFdy(vOcUv1) * ocLiverySize));
      float ocSharp = clamp(0.8 / max(ocTexels, 1e-4), 1.0, 4.0);
      float ocAlpha = clamp((ocLivery.a - 0.5) * ocSharp + 0.5, 0.0, 1.0);
      ocLivery = vec4(ocLivery.rgb * (ocAlpha / max(ocLivery.a, 1e-3)), ocAlpha);
      float ocLiveryOn = uOcFinish.w * ocHasUv;
      vec3 ocLiveryColor = sRGBTransferEOTF(vec4(ocLivery.rgb / max(ocLivery.a, 1e-3), 1.0)).rgb * ocLivery.a;
      diffuseColor.rgb = diffuseColor.rgb * (1.0 - ocLivery.a * ocLiveryOn) + ocLiveryColor * ocLiveryOn;
    }
    // The flop: aluminium flakes lie flat in the base coat, so a metallic is light face-on and dark edge-on; pearl mica shifts its
    // hue towards the edges. Both are what tells them from a solid colour across a curved panel.
    if (uOcFlop.w > 0.0) {
      float ocEdge = 1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition)));
      #ifdef USE_IRIDESCENCE
        float ocShift = ocEdge; // mica turns from a modest angle on (squared, the pearl read as a plain cream)
      #else
        float ocShift = ocEdge * ocEdge;
      #endif
      diffuseColor.rgb *= mix(vec3(1.0), uOcFlop.rgb, uOcFlop.w * ocShift);
    }
    ocWear(ocField);
    ocCrash();
    vec3 ocBase = diffuseColor.rgb;
    float ocLum = dot(ocBase, vec3(0.2126, 0.7152, 0.0722));
    // Scuffed clear coat scatters (a matte, paler, greyer version of the colour, a little of its hue kept); fine lines paler still;
    // primer a mid grey below them; bare metal; the shadowed groove walls and dirty edges darken whatever is there. Light marks pale,
    // deep ones grey or bright: at 0.3 the primer was as pale as the scuffs, and every mark read as one kind (blind review 7).
    // (Plastic never turns its field on: wear.js.)
    vec3 ocScuffed = mix(ocBase, mix(vec3(ocLum) * 1.1 + 0.1, ocBase * 1.8 + vec3(ocLum) * 0.5 + 0.05, 0.35), 0.75);
    ocBase = mix(ocBase, ocScuffed, clamp(ocHaze * 0.6, 0.0, 1.0));
    ocBase = mix(ocBase, min(mix(vec3(ocLum) * 1.15 + 0.24, ocBase * 2.4 + vec3(ocLum) * 0.5 + 0.1, 0.35), vec3(0.85)), ocCoat * 0.85);
    ocBase = mix(ocBase, vec3(0.2, 0.2, 0.195), ocPrimer);
    ocBase = mix(ocBase, vec3(0.5, 0.5, 0.52), ocMetal);
    ocBase *= 1.0 - ocDark * 0.75;
    // Dirt (dry road film) and mud from the model's affinity map, or from the surface's facing where there is none.
    vec3 ocWorldN = normalize((vec4(normalize(vNormal), 0.0) * viewMatrix).xyz);
    float ocUseMap = uOcModel.y * ocHasUv;
    // R is an occlusion on every map: a full AO, or (an affinity-only bake) the shelter of the wheel wells and the underbody, so
    // MINIMAL's arch liners and what shows of the underbody sit in shade rather than taking the full sky fill.
    ocAO = mix(1.0, ocGrime.r, ocUseMap);
    // Without the bake only the facing is known: undersides and lower slopes take film and mud, sides a light even film, tops
    // stay clean. (0.62 on the sides laid a grey veil over the whole car on MINIMAL; 0.35 read as no grime at all.)
    float ocDirtAff = mix(0.5 - 0.45 * ocWorldN.y, ocGrime.g, ocUseMap);
    float ocMudAff = mix(0.75 * smoothstep(0.05, -0.6, ocWorldN.y), ocGrime.b, ocUseMap);
    float ocBreak = 0.5, ocSplat = 0.5;
    if (uOcDirt.z > 0.5 && ocHasUv > 0.5 && uOcDirt.x + uOcDirt.y > 0.001) {
      // Rotated octaves and a domain warp: value noise on its own grid thresholds into square blocks.
      // As loop bodies (see ocLoops): the two warp noises, then the breakup's three octaves and the splats' two.
      vec2 ocQ = mat2(0.8, -0.6, 0.6, 0.8) * ocP, ocR = mat2(0.5, 0.866, -0.866, 0.5) * ocP;
      vec2 ocWarp = vec2(0.0);
      int ocWarps = ocLoops(2), ocOctaves = ocLoops(5);
      for (int k = 0; k < ocWarps; k++) {
        float ocV = ocNoise((k == 0 ? ocQ : ocR) * 2.3, k == 0 ? 61u : 67u) - 0.5;
        if (k == 0) ocWarp.x = ocV; else ocWarp.y = ocV;
      }
      ocBreak = 0.0; ocSplat = 0.0;
      for (int k = 0; k < ocOctaves; k++) {
        // (point, warp, salt, weight): Q*7 + w*1.6, R*19 + w*3, Q.yx*53 (the breakup); R*15 + w*2.5, Q*41 + w*6 (the splats).
        // The splats lean on the fine octave: mud thins upwards into specks, not into the coarse octave's blobs. Both sets are fine
        // and even: a 25 cm octave (Q*4) with half the weight laid pale and dark blotches over the upper panels, read as camouflage
        // (blind review 8).
        vec2 ocAt = k == 0 ? ocQ * 7.0 : k == 1 ? ocR * 19.0 : k == 2 ? ocQ.yx * 53.0 : k == 3 ? ocR * 15.0 : ocQ * 41.0;
        float ocW = k == 0 ? 1.6 : k == 1 ? 3.0 : k == 2 ? 0.0 : k == 3 ? 2.5 : 6.0;
        float ocV = ocNoise(ocAt + ocWarp * ocW, k == 0 ? 41u : k == 1 ? 43u : k == 2 ? 59u : k == 3 ? 47u : 53u)
          * (k == 0 ? 0.4 : k == 1 ? 0.35 : k == 2 ? 0.25 : k == 3 ? 0.3 : 0.7);
        if (k < 3) ocBreak += ocV; else ocSplat += ocV;
      }
    }
    // Road film grows with the affinity (crevices, low panels, the tail); the breakup scales it rather than adding to it, so clean
    // upper panels stay clean instead of collecting blotches.
    // (The breakup's swing is modest: a wide one turned a light film into grey clouds over the doors and the boot in the blind review.)
    // It scales the film after the ramp, not inside it: inside, the steep ramp turned its swing into pale and clean patches.
    ocDirtAmt = min(1.0, smoothstep(0.1, 0.65, uOcDirt.x * ocDirtAff) * (0.8 + 0.4 * ocBreak));
    ocMudAmt = smoothstep(0.3, 0.8, uOcDirt.y * ocMudAff * 1.6 + (ocSplat - 0.5) * 0.6);
    ocBase = mix(ocBase, vec3(0.19, 0.17, 0.14), ocDirtAmt * 0.75);
    ocBase = mix(ocBase, vec3(0.075, 0.048, 0.027), ocMudAmt);
    diffuseColor.rgb = ocBase;
  }`;
const ROUGHNESS = `
  #include <roughnessmap_fragment>
  roughnessFactor = mix(roughnessFactor, 0.6, max(ocHaze * 0.7, ocCoat));
  roughnessFactor = mix(roughnessFactor, 0.85, ocPrimer);
  // Bare steel in a gouge is torn, not polished: rough enough to catch the sky and read bright, not mirror the street dark.
  roughnessFactor = mix(roughnessFactor, 0.42, ocMetal);
  roughnessFactor = mix(roughnessFactor, 0.78, ocDirtAmt);
  roughnessFactor = mix(roughnessFactor, 0.9, ocMudAmt);
  // Metallic flakes: one random facet per flake cell (UV1 metres), its tilt resolved only while a pixel spans few flakes.
  ocFlakeOn = 0.0; ocFlakeTilt = vec3(0.0);
  if (uOcFinish.x > 0.001 && ocHasUv > 0.5) {
    float ocSize = 0.0014 * max(0.25, uOcFinish.y);
    float ocFw = max(length(ocDpx), length(ocDpy));
    float ocVis = 1.0 - smoothstep(0.35 * ocSize, 1.4 * ocSize, ocFw);
    if (ocVis > 0.0) {
      uvec3 ocH = ocHash(uvec3(uvec2(ivec2(floor(ocP / ocSize)) + 32768), 71u));
      // Most cells hold a flake: at 45% (and a 0.1 disc, a 3 degree lobe, 1.5 strength) the HIGH close-up's sill glint held a dozen
      // faint specks and read as solid paint (blind review 13).
      float ocPresent = step(ocUnit(ocH.z), 0.7);
      // The flake is a small disc in its cell (a fifth of it across, off centre), its edge filtered over the pixel: a whole cell
      // glinting drew 2 px white blocks on a close door, read as snow (blind review 9). Close up it is a pinpoint; once the disc is
      // under a pixel its glint thins with its width (not its area: that left no sparkle at all), before ocVis fades it.
      vec2 ocOff = (vec2(ocUnit(ocH.y ^ ocH.z), ocUnit(ocH.x ^ ocH.z)) - 0.5) * 0.5;
      float ocPx = max(ocFw / ocSize, 1e-3);
      float ocDisc = 0.14;
      float ocCover = (1.0 - smoothstep(ocDisc - ocPx * 0.5, ocDisc + ocPx * 0.5, length(fract(ocP / ocSize) - 0.5 - ocOff)))
        * min(1.0, ocDisc * 2.0 / ocPx);
      ocFlakeTilt = vec3(ocUnit(ocH.x) * 2.0 - 1.0, ocUnit(ocH.y) * 2.0 - 1.0, 0.0) * ocPresent * ocVis * uOcFinish.x;
      ocFlakeOn = ocPresent * ocVis * ocCover * (1.0 - max(ocDirtAmt, ocMudAmt)) * (1.0 - max(max(ocCoat, ocPrimer), ocMetal));
    }
  }`;
const METALNESS = `
  #include <metalnessmap_fragment>
  metalnessFactor = mix(metalnessFactor, 0.0, max(max(ocPrimer, ocCoat * 0.5), max(ocDirtAmt, ocMudAmt)));
  metalnessFactor = mix(metalnessFactor, 1.0, ocMetal);`;
// Scratch grooves and flakes tilt the base layer's normal (UV1 frame); orange peel ripples the clear coat's.
const NORMAL = `
  #include <normal_fragment_maps>
  vec3 ocT = vec3(0.0), ocB = vec3(0.0);
  if (ocHasUv > 0.5 && (dot(ocTilt, ocTilt) > 1e-6 || ocFlakeOn > 0.0 || uOcFinish.z > 0.0)) ocFrame(normal, ocT, ocB);
  if (uOcWear.y > 0.5 && dot(ocTilt, ocTilt) > 1e-6) normal = normalize(normal + ocT * ocTilt.x + ocB * ocTilt.y);
  // A flake is its own tiny mirror: its facet only adds glints of the direct lights (RE_Direct below), the shading normal stays
  // smooth, so the paint does not turn to grain in diffuse light.
  ocFlakeN = ocFlakeOn > 0.0 ? normalize(normal + (ocT * ocFlakeTilt.x + ocB * ocFlakeTilt.y) * 0.26) : normal;`;
// Flake glints: each direct light (shadowed already) reflects in the flakes whose facet sits within ~2 to 5 degrees of its half vector.
const GLINT = `
  #include <lights_physical_pars_fragment>
  void RE_Direct_Oc( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal,
      const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material,
      inout ReflectedLight reflectedLight ) {
    RE_Direct_Physical( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
    if ( ocFlakeOn > 0.0 ) {
      vec3 ocH = normalize( directLight.direction + geometryViewDir );
      float ocG = smoothstep( 0.9962, 0.9992, dot( ocFlakeN, ocH ) ) * ocFlakeOn * uOcFinish.x;
      // An aluminium flake mirrors the sun, tinted by the paint round it; at full white strength (5.0) one flake read as a hot pixel
      // (blind review 7).
      vec3 ocSpec = material.specularColor;
      vec3 ocFlakeTint = mix( vec3( 1.0 ), ocSpec / max( max( ocSpec.r, max( ocSpec.g, ocSpec.b ) ), 1e-4 ), 0.6 );
      reflectedLight.directSpecular += directLight.color * ocFlakeTint * ( ocG * 2.6 * saturate( dot( geometryNormal, directLight.direction ) ) );
    }
  }
  #undef RE_Direct
  #define RE_Direct RE_Direct_Oc`;
const CLEARCOAT_NORMAL = `
  #include <clearcoat_normal_fragment_maps>
  #ifdef USE_CLEARCOAT
    if (uOcFinish.z > 0.0 && ocHasUv > 0.5) {
      // Long-wave peel (wave-scan "long wave", several mm) with a slope of a few tenths of a degree: a slight waviness in the
      // horizon's reflection, never a grain on the panel (0.012 rad at 4.5 mm read as hammered paint in the HIGH close-up).
      float ocWave = 0.0075;
      float ocFwP = max(length(ocDpx), length(ocDpy));
      float ocVisP = 1.0 - smoothstep(0.08 * ocWave, 0.6 * ocWave, ocFwP);
      if (ocVisP > 0.0) {
        // Two octaves as one loop body (see ocLoops).
        vec2 ocG = vec2(0.0);
        int ocOctaves = ocLoops(2);
        for (int k = 0; k < ocOctaves; k++)
          ocG += (k == 0 ? 1.0 : 0.3) * ocNoiseGrad(ocP / (k == 0 ? ocWave : ocWave * 0.5), k == 0 ? 83u : 89u).yz;
        clearcoatNormal = normalize(clearcoatNormal - (ocT * ocG.x + ocB * ocG.y) * 0.0045 * uOcFinish.z * ocVisP);
      }
    }
  #endif`;
// Worn and dirty clear coat stops reflecting; a scuffed or grimy surface loses the coat's gloss entirely. So does a gouge's shadowed
// wall and the torn edge round it: with the coat still mirroring the sky there, a groove on dark paint read as one more pale line.
const LIGHTS = `
  #include <lights_physical_fragment>
  #ifdef USE_CLEARCOAT
    material.clearcoat *= 1.0 - clamp(ocHaze * 0.6 + ocCoat + ocPrimer + ocMetal + ocDark * 0.8 + ocDirtAmt * 0.8 + ocMudAmt, 0.0, 1.0);
  #endif`;
// The flakes and chrome mirror the open sky. The clear coat mirrors the street (the skyline up to ~25 degrees, in shade) and only
// 0.45 of the sky. A bright fill sky has no detail, so mirroring all of it at the clear coat's Fresnel lays a grey veil over the
// whole body (a deep blue read as dusty pale blue, a solid red as pink). This keeps the base deep and the sharp skyline line.
// Under a clear coat the base layer's own reflection is the pigment's: a solid colour has none worth drawing (its 4 % Fresnel of
// the open sky is the milky veil the blind review saw), metallic flakes and pearl mica keep theirs, strongest face-on (the flop).
const SKY = `
  #include <lights_fragment_maps>
  #if !defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
    if (uOcSkyZenith.w > 0.0) {
      vec3 ocR = normalize((vec4(reflect(-geometryViewDir, geometryNormal), 0.0) * viewMatrix).xyz);
      // A face turned to the road (an arch lip's return, a sill's underside) sees the car's own shadow there, not open ground:
      // a metallic arch return mirrored the grey road as a pale slab in the blind review.
      float ocNy = (vec4(geometryNormal, 0.0) * viewMatrix).y;
      float ocUnder = 1.0 - 0.8 * smoothstep(0.1, 0.6, -ocNy);
      float ocBaseSky = ocUnder;
      // A real door leans in above its waist (tumblehome), so a chrome side mirrors a horizon running along it: the skyline and
      // the sky above, the street below. The cars' sides are flat and upright, and seen from above a flat chrome door mirrored only
      // the street and read as dark grey paint (blind review 12). A mirror's upright face reflects as if it leaned in ~7 degrees.
      float ocLean = 0.25 * (1.0 - smoothstep(0.08, 0.25, material.roughness)) * (1.0 - smoothstep(0.2, 0.5, abs(ocNy)));
      vec3 ocRb = normalize(ocR + vec3(0.0, ocLean, 0.0));
      #ifdef USE_CLEARCOAT
        float ocPigment = metalnessFactor;
        #ifdef USE_IRIDESCENCE
          ocPigment = max(ocPigment, material.iridescence * 0.8);
        #endif
        ocBaseSky *= mix(1.0, ocPigment * (0.35 + 0.65 * saturate(dot(geometryNormal, geometryViewDir))) * uOcSkyShare.x, material.clearcoat);
      #endif
      vec3 ocBaseTint = vec3(1.0);
      #ifdef USE_CLEARCOAT
        // Under a clear coat the base's reflection comes back through the coat in the flakes' own colour: the white grazing Fresnel
        // of a bare surface is the coat's, drawn once by it. Untinted, a metallic hood mirrored the sky as a grey film (blind review 7).
        vec3 ocHue = diffuseColor.rgb / max(max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b)), 1e-4);
        ocBaseTint = mix(vec3(1.0), ocHue, material.clearcoat);
      #endif
      radiance += ocSky(ocRb, material.roughness, 0.16, 0.0) * uOcSkyZenith.w * ocBaseSky * ocBaseTint;
      #ifdef USE_CLEARCOAT
        vec3 ocRc = normalize((vec4(reflect(-geometryViewDir, geometryClearcoatNormal), 0.0) * viewMatrix).xyz);
        clearcoatRadiance += ocSky(ocRc, material.clearcoatRoughness, 0.42, 1.0) * (uOcSkyZenith.w * uOcSkyShare.y * ocUnder);
      #endif
    }
  #endif`;
const OCCLUSION = `
  #include <aomap_fragment>
  {
    float ocOcc = ocAO;
    reflectedLight.indirectDiffuse *= ocOcc;
    float ocDotNV = saturate(dot(geometryNormal, geometryViewDir));
    // Without the baked AO (MINIMAL, or before the bake lands) nothing tells a door shut-line's inner face from open paint, and
    // seen edge-on it mirrors the bright horizon as a white seam. Faces that steep are almost always inside a gap, so the sky fill
    // fades there; with the bake, its AO does this job.
    float ocGraze = mix(0.2 + 0.8 * smoothstep(0.03, 0.3, ocDotNV), 1.0, uOcModel.z * ocHasUv);
    float ocSpecOcc = computeSpecularOcclusion(ocDotNV, ocOcc, material.roughness) * ocGraze;
    reflectedLight.indirectSpecular *= ocSpecOcc;
    #ifdef USE_CLEARCOAT
      clearcoatSpecularIndirect *= computeSpecularOcclusion(ocDotNV, ocOcc, material.clearcoatRoughness) * ocGraze;
    #endif
  }`;

const HOOKS = [
  ['#include <color_fragment>', COLOR],
  ['#include <roughnessmap_fragment>', ROUGHNESS],
  ['#include <metalnessmap_fragment>', METALNESS],
  ['#include <normal_fragment_maps>', NORMAL],
  ['#include <clearcoat_normal_fragment_maps>', CLEARCOAT_NORMAL],
  ['#include <lights_physical_fragment>', LIGHTS],
  ['#include <lights_fragment_maps>', SKY],
  ['#include <aomap_fragment>', OCCLUSION],
  ['#include <lights_physical_pars_fragment>', GLINT],
];

// Patch a compiled shader's source. Throws if three's chunks moved (a three upgrade), rather than drawing a silently unpatched car.
export function patchPaintShader(shader, uniforms) {
  Object.assign(shader.uniforms, uniforms);
  let fragment = shader.fragmentShader;
  for (const [hook, replacement] of HOOKS) {
    if (!fragment.includes(hook)) throw new Error(`vehicle-materials: shader hook ${hook} is missing`);
    fragment = fragment.replace(hook, replacement);
  }
  shader.fragmentShader = fragment.replace('#include <common>', `#include <common>\n${FRAGMENT_DECLARE}`);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERTEX_DECLARE}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_BODY}`);
}

// ---- uniforms and install -------------------------------------------------------------------------------------------------------
// System-wide uniforms every patched material shares (one object each, so setting the sky once updates every car) and the 1x1
// blank textures a material starts with.
export function createPaintShared(THREE) {
  const pixel = (bytes, colorSpace) => {
    const texture = new THREE.DataTexture(new Uint8Array(bytes), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.colorSpace = colorSpace;
    texture.needsUpdate = true;
    return texture;
  };
  const shared = {
    blankField: pixel([0, 0, 128, 128], THREE.NoColorSpace),
    blankGrime: pixel([255, 110, 40, 255], THREE.NoColorSpace),
    blankLivery: pixel([0, 0, 0, 0], THREE.NoColorSpace),
    uOcSkyZenith: { value: new THREE.Vector4(0, 0, 0, 0) },
    uOcSkyHorizon: { value: new THREE.Vector3() },
    uOcSkyGround: { value: new THREE.Vector3() },
    uOcSkyShare: { value: new THREE.Vector2(1, 0.45) },
    // Sky radiance (linear). `fill` 0 turns the fallback off; it is ignored where a scene has an environment map.
    // `base` scales the metallic base layer's mirrored sky under a clear coat, `coat` is the clear coat's share of the sky. A sky
    // with no detail in it (a flat hemisphere fill) mirrored at full strength by the flakes reads as a milky veil on pristine
    // metallic paint (OpenCity M1-E blind review 1); such a host turns `base` down. Both are uniforms: nothing recompiles.
    setSky({ zenith = [0.35, 0.45, 0.62], horizon = [0.75, 0.78, 0.8], ground = [0.12, 0.11, 0.1], fill = 1, base = 1, coat = 0.45 } = {}) {
      shared.uOcSkyZenith.value.set(zenith[0], zenith[1], zenith[2], fill);
      shared.uOcSkyShare.value.set(base, coat);
      shared.uOcSkyHorizon.value.fromArray(horizon);
      shared.uOcSkyGround.value.fromArray(ground);
    },
    // The sky from a HemisphereLight: three's hemisphere irradiance is colour x intensity, so the radiance is that over pi.
    // A hemisphere's ground colour is bounce light, tinted to warm the shading. What a mirror sees down there is mostly grey road,
    // so the reflected ground keeps only `groundTint` of that hue (chrome read as tan paint with the full tint).
    setSkyFromHemisphere(light, { fill = 1, horizonLift = 1.25, groundTint = 0.3, base = 1, coat = 0.45 } = {}) {
      const k = light.intensity / Math.PI;
      const sky = [light.color.r * k, light.color.g * k, light.color.b * k];
      const { r, g, b } = light.groundColor;
      const grey = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const ground = [r, g, b].map(value => (grey + (value - grey) * groundTint) * k);
      shared.setSky({ zenith: sky, ground, horizon: sky.map((value, i) => (value * 0.7 + ground[i] * 0.3) * horizonLift), fill, base, coat });
    },
    dispose() { shared.blankField.dispose(); shared.blankGrime.dispose(); shared.blankLivery.dispose(); },
  };
  shared.setSky();
  return shared;
}

// A material's own uniforms. The model-level ones (the grime map and uOcModel) are shared by reference with the material a copy was
// made from, so a bake that lands later reaches every car of the model; the car-level ones are copied.
function paintUniforms(THREE, shared, kind, from) {
  return {
    uOcModel: from?.uOcModel ?? { value: new THREE.Vector4(0, 0, 0, 0) },
    uOcGrime: from?.uOcGrime ?? { value: shared.blankGrime },
    uOcField: { value: from?.uOcField.value ?? shared.blankField },
    uOcLivery: { value: from?.uOcLivery.value ?? shared.blankLivery },
    uOcWear: { value: from ? from.uOcWear.value.clone() : new THREE.Vector4(0, 1, kind, 0.28) },
    uOcFinish: { value: from ? from.uOcFinish.value.clone() : new THREE.Vector4(0, 1, 0, 0) },
    uOcDirt: { value: from ? from.uOcDirt.value.clone() : new THREE.Vector4(0, 0, 1, 0) },
    uOcFlop: { value: from ? from.uOcFlop.value.clone() : new THREE.Vector4(1, 1, 1, 0) },
    uOcSkyZenith: shared.uOcSkyZenith,
    uOcSkyHorizon: shared.uOcSkyHorizon,
    uOcSkyGround: shared.uOcSkyGround,
    uOcSkyShare: shared.uOcSkyShare,
  };
}

const installed = new WeakMap(); // material -> { uniforms, kind, followers, car }
export const paintUniformsOf = material => installed.get(material)?.uniforms ?? null;
export const isPaintPatched = material => installed.has(material);

// Install the patch on a material (a source material at load, before any car is cloned from it). The material's earlier
// onBeforeCompile and program key are kept and chained; its clone() re-installs the patch with copied uniforms, so every per-car
// copy (the vehicle binding's paint clone, the damage layer's crack clone) keeps the shared program.
export function installPaint(material, { THREE, shared, kind = PAINT_KINDS.paint, from } = {}) {
  if (installed.has(material)) return installed.get(material).uniforms;
  const uniforms = paintUniforms(THREE, shared, kind, from);
  const entry = { uniforms, kind, followers: new Set(), car: false };
  installed.set(material, entry);
  const compile = material.onBeforeCompile, key = material.customProgramCacheKey;
  const ownKey = Object.hasOwn(material, 'customProgramCacheKey');
  material.onBeforeCompile = function (shader, renderer) {
    compile?.call(this, shader, renderer);
    patchPaintShader(shader, uniforms);
  };
  material.customProgramCacheKey = function () { return `${ownKey ? key.call(this) : ''}|${PAINT_PROGRAM_KEY}`; };
  // A mesh with no `crumple` attribute reads zero (prepare gives the model's meshes one; this covers any other geometry).
  material.defaultAttributeValues = { ...(material.defaultAttributeValues ?? {}), crumple: [0, 0] };
  const cloneBefore = Object.hasOwn(material, 'clone') ? material.clone : null;
  material.clone = function () {
    const copy = cloneBefore ? cloneBefore.call(this) : Object.getPrototypeOf(this).clone.call(this);
    // A copy made by an earlier patch's clone already carries that patch; a plain copy carries none (Material.copy drops hooks).
    if (!cloneBefore) { copy.onBeforeCompile = compile ?? copy.onBeforeCompile; if (ownKey) copy.customProgramCacheKey = key; }
    installPaint(copy, { THREE, shared, kind, from: uniforms });
    // Copies follow this material's model-level state (fleet grime, tier, model livery) until a car skin claims them.
    entry.followers.add(copy);
    copy.addEventListener('dispose', () => entry.followers.delete(copy));
    return copy;
  };
  material.needsUpdate = true;
  return uniforms;
}

// ---- finishes -------------------------------------------------------------------------------------------------------------------
// Apply a resolved finish (finishes.js resolveFinish) to a patched physical material. Crossing clearcoat 0 <-> >0 or iridescence
// 0 <-> >0 switches between the three prewarmed programs (MeshPhysicalMaterial bumps its version itself); nothing else compiles.
export function applyFinish(material, finish, { THREE, tier } = {}) {
  const uniforms = paintUniformsOf(material);
  if (finish.color && material.color) material.color.setRGB(finish.color[0], finish.color[1], finish.color[2], THREE.SRGBColorSpace);
  material.roughness = finish.roughness;
  material.metalness = finish.metalness;
  if (material.isMeshPhysicalMaterial) {
    material.clearcoat = finish.clearcoat;
    material.clearcoatRoughness = finish.clearcoatRoughness;
    material.iridescence = finish.program === 'pearl' ? Math.max(0.05, finish.pearl) : 0;
    material.iridescenceIOR = finish.iridescenceIOR;
    material.iridescenceThicknessRange = [...finish.iridescenceThickness];
  }
  if (uniforms) {
    // The finish's own flake and peel ride in userData (Material.copy keeps it), so a tier change can rescale them.
    material.userData.ocFinish = { flake: finish.flake, peel: finish.peel };
    retierFinish(material, tier);
    uniforms.uOcFinish.value.y = finish.flakeScale || 1;
    const flop = finish.flop ?? [1, 1, 1, 0];
    uniforms.uOcFlop.value.set(flop[0], flop[1], flop[2], flop[3]);
    uniforms.uOcFinish.value.w = Math.max(uniforms.uOcFinish.value.w, finish.wrap);
  }
  return material;
}

// A car's own copy: model-level updates stop reaching it (its skin writes the car's grime, tier and livery itself).
export function markCarMaterial(material) {
  const entry = installed.get(material);
  if (entry) entry.car = true;
}

// Push a source material's model-level state (dirt and mud, the finish's flake, peel and wrap, the model livery) to every copy made
// from it that no car has claimed: the instanced batch and pivot materials the vehicle renderer clones for pristine cars, and the
// per-car tint copies. Uniform writes only.
export function syncFollowers(material) {
  const entry = installed.get(material);
  if (!entry) return;
  for (const copy of entry.followers) {
    const own = installed.get(copy);
    if (!own || own.car) continue;
    own.uniforms.uOcDirt.value.copy(entry.uniforms.uOcDirt.value);
    own.uniforms.uOcFinish.value.copy(entry.uniforms.uOcFinish.value);
    own.uniforms.uOcFlop.value.copy(entry.uniforms.uOcFlop.value);
    own.uniforms.uOcLivery.value = entry.uniforms.uOcLivery.value;
    if (material.userData.ocFinish) copy.userData.ocFinish = { ...material.userData.ocFinish };
    syncFollowers(copy);
  }
}

// Scale a finished material's flake and orange peel to a quality tier (uniforms only).
export function retierFinish(material, tier) {
  const uniforms = paintUniformsOf(material);
  const raw = material.userData?.ocFinish;
  if (!uniforms || !raw) return;
  uniforms.uOcFinish.value.x = raw.flake * (tier?.flake ?? 1);
  uniforms.uOcFinish.value.z = raw.peel * (tier?.peel ?? 1);
}
