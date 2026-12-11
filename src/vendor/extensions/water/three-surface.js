// three.js water surface: one ShaderMaterial (one program) for every body, drawn as tiles with distance LODs.
//
// Geometry is in world coordinates at the body's still level. Each vertex carries its bed height (aBed) and its wave
// modulation (aMod, from world.modulation: exposure x shelter x shoreline) computed on the CPU from the same functions the
// physics queries use, and the vertex shader runs the same Gerstner sum (waves.js WAVES_GLSL) with the phases the core
// reduced in double precision. So at every vertex the drawn surface IS world.getSurfaceHeight; between vertices it is the
// linear interpolation of it (finer tiles near the camera; finer on higher tiers). Far out, where the vertices or the
// pixels are too sparse for the shortest waves, those waves fade from the drawing (waves.js waveWeight) instead of
// aliasing into moire; the physics keeps them.
//
// Tier features are uniforms, never defines: detail normals, foam, rain ripples, screen-space refraction (a framebuffer
// copy, mid and high), sun sparkle. Foam is per style (a pool or a fen has no swash) and follows the local wave energy
// (whitecaps only where the waves are big); the world's obstacle edges nearest the camera get a foam lip; a sheltered
// basin's murk (world.murk) greens and clouds it. Switching tier or weather never compiles a program (A7g). prewarm() compiles it.
// The fragment composites in display space so the result matches the scene's tone mapping and output colour space.
import { MAX_WAVES, WAVES_GLSL } from './waves.js';

export const MAX_RINGS = 16;
export const MAX_EDGES = 12;

const VERTEX = /* glsl */`
#define WATER_WAVES ${MAX_WAVES}
attribute float aBed;
attribute float aMod;
attribute float aSkirt;
attribute float aMurk;
varying vec3 vWorld;
varying float vMurk;
varying vec3 vNormalW;
varying float vBed;
varying float vMod;
varying float vLevel;
varying float vCrest;
varying float vLost;
varying float vSkirt;
uniform float uAmpSum;
uniform vec4 uFilter;      // x near vertex spacing (m), y z LOD distances (m), w pixel angle (rad)
uniform vec3 uLodFactor;
uniform float uRough;     // gain on the slope variance the mesh drops (vLost)
#include <common>
#include <fog_pars_vertex>
#include <logdepthbuf_pars_vertex>
${WAVES_GLSL}
void main() {
  vec2 p0 = position.xz;
  // Wave filter inputs. Tiles take their LOD from their nearest point, so the spacing a tile this far out can have is at
  // most this ramp (continuous across tiles, so neighbours filter alike). The ramp is done by the LOD distance: a coarse
  // tile starting there must already filter for its own spacing, or the waves its mesh cannot carry alias into a bright
  // band along the LOD line. The pixel footprint stretches along the view by 1 / sin(grazing angle).
  vec2 toV = p0 - cameraPosition.xz;
  float dh = length(toV);
  vec2 viewH = dh > 1e-3 ? toV / dh : vec2(1.0, 0.0);
  float spacing = uFilter.x * mix(mix(uLodFactor.x, uLodFactor.y, smoothstep(uFilter.y - 12.0, uFilter.y, dh)),
    uLodFactor.z, smoothstep(uFilter.z - 12.0, uFilter.z, dh));
  float dist = length(vec3(toV.x, position.y - cameraPosition.y, toV.y));
  float across = uFilter.w * dist;
  float along = across / max(abs(cameraPosition.y - position.y) / max(dist, 1e-3), 0.01);
  vec3 n;
  float lost;
  vec3 d = waterDisplaceFiltered(p0, aMod, spacing, viewH, along, across, n, lost);
  vLost = min(lost * uRough, 0.08);
  vec3 world = vec3(p0.x + d.x, position.y + d.y, p0.y + d.z);
  // The skirt drops a tile's rim (hiding cracks between LODs) but is shaded as the surface it hangs from, or its deeper
  // point reads as a shallower water column and a different view angle, a seam along the tile edges.
  vWorld = world;
  world.y -= aSkirt;
  vSkirt = aSkirt;
  vNormalW = n;
  vBed = aBed;
  vMod = aMod;
  vMurk = aMurk;
  vLevel = position.y;
  vCrest = d.y / max(uAmpSum * max(aMod, 0.02), 0.02);
  vec4 mvPosition = viewMatrix * vec4(world, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  #include <fog_vertex>
}
`;

const FRAGMENT = /* glsl */`
#define MAX_RINGS ${MAX_RINGS}
#define MAX_EDGES ${MAX_EDGES}
uniform float uTime;
uniform float uRain;
uniform float uWind;
uniform vec2 uWindDir;
uniform vec3 uShallow;
uniform vec3 uDeep;
uniform vec3 uScatter;
uniform vec3 uAbsorb;
uniform vec3 uSky;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunStrength;  // 1 in clear daylight, less under cloud, 0 at night
uniform vec3 uFoam;
uniform float uClarity;
uniform vec4 uTier;        // x detail normal waves (0..3), y foam, z rain ripples, w refraction
uniform vec4 uTier2;       // x sparkle, y underwater camera, z murk (0..1 per material), w crest foam scale
uniform vec4 uLook;        // x shore swash foam, y foam lip at obstacle edges, z sheen (per material)
uniform vec3 uSilt;        // the colour a sheltered basin's murk pulls the water towards
uniform vec3 uBed;         // the body's bed colour (per material), for the tint of the bed seen through without refraction
uniform vec4 uEdgeA[MAX_EDGES];   // obstacle segment a.x, a.z, b.x, b.z
uniform float uEdgeR[MAX_EDGES];  // its radius (a pillar is a point and a radius)
uniform int uEdgeCount;
uniform sampler2D uScene;
uniform vec2 uViewport;
uniform vec4 uRingA[MAX_RINGS];   // x, z, age, life
uniform vec4 uRingB[MAX_RINGS];   // radius, strength, vx, vz
uniform int uRingCount;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vBed;
varying float vMod;
varying float vLevel;
varying float vCrest;
varying float vLost;
varying float vSkirt;
varying float vMurk;
#include <common>
#include <fog_pars_fragment>
#include <logdepthbuf_pars_fragment>

float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}
// three prepends the tone-mapping and colour-space chunks to every ShaderMaterial; toneMapping() exists only when the
// target is tone mapped (not inside a render target), hence the guard.
vec3 outColor(vec3 linear) {
  #ifdef TONE_MAPPING
  linear = toneMapping(linear);
  #endif
  return linearToOutputTexel(vec4(linear, 1.0)).rgb;
}

void main() {
  #include <logdepthbuf_fragment>
  vec2 p = vWorld.xz;
  // Screen-space footprint of the surface: every pattern finer than a few pixels fades to its mean (no moire far out).
  vec2 dpx = dFdx(p), dpy = dFdy(p);
  // A skirt hangs straight down, so p does not change down it and its footprint reads as tiny: the detail waves and
  // sparkle then alias on it into a dashed dark or bright seam along the LOD lines. A skirt takes no detail at all.
  if (vSkirt > 0.0) { dpx = vec2(1e3); dpy = vec2(1e3); }
  float fw = max(length(dpx), length(dpy));
  vec3 N = normalize(vNormalW);
  float calm = clamp(vMod * 4.0, 0.15, 1.0);
  // Detail: short analytic waves round the wind (visual only, never in the physics surface). Each is set by its slope,
  // which grows with the wind and is capped (a storm once tilted them past 45 degrees into bright parallel bands), scaled by
  // the body's exposure (a sheltered harbour or canal is choppier than a pool, calmer than the sea), broken into wave
  // groups by a slow noise envelope, and faded by the pixel footprint along its own direction.
  float chop = min(0.04 + 0.006 * uWind, 0.15) * clamp(0.05 + 0.95 * vMod * vMod, 0.05, 1.0);
  for (int i = 0; i < 3; i++) {
    if (float(i) >= uTier.x) break;
    float fi = float(i);
    float ang = atan(uWindDir.y, uWindDir.x) + (fi - 1.0) * 0.9;
    vec2 dir = vec2(cos(ang), sin(ang));
    float wavelength = 0.55 + fi * 0.85;
    float k = 6.2831853 / wavelength;
    float w = sqrt(9.81 * k);
    float along = length(vec2(dot(dpx, dir), dot(dpy, dir)));
    float group = 0.2 + 0.8 * vnoise(p * (0.45 / wavelength) + vec2(fi * 7.3, -fi * 3.1) - dir * (uTime * 0.6));
    float slope = chop / (1.0 + 0.5 * fi) * group * (1.0 - smoothstep(0.18 * wavelength, 0.42 * wavelength, along));
    float th = k * dot(dir, p) - w * uTime + fi * 1.7;
    N.xz -= dir * (slope * cos(th));
  }
  // Rain ripples: one expanding ring per cell, random phase (rings 0.11 m apart: only near the camera). rainMark keeps how
  // much ring is under the pixel, so the rings also show on water whose reflection is weak (a dark pond, a bright pool).
  float rainMark = 0.0;
  float rippleFade = 1.0 - smoothstep(0.025, 0.06, fw);
  if (uTier.z > 0.5 && uRain > 0.02 && rippleFade > 0.0) {
    vec2 cell = floor(p / 0.7);
    vec2 local = p - (cell + 0.5) * 0.7;
    float h = hash12(cell);
    vec2 c = (vec2(hash12(cell + 17.0), hash12(cell + 29.0)) - 0.5) * 0.3;
    float age = fract(uTime * (0.7 + 0.6 * h) + h);
    float r = length(local - c);
    float ring = sin((r - age * 0.38) * 55.0) * exp(-abs(r - age * 0.38) * 32.0) * (1.0 - age) * step(h, uRain * 1.1);
    N.xz += normalize(local - c + 1e-4) * ring * 0.35 * rippleFade;
    rainMark += abs(ring) * rippleFade;
  }
  // Farther out the same rain reads as fewer, larger rings (cells of 2.4 m, rings 0.35 m apart), until those are a few
  // pixels too.
  float rippleFar = smoothstep(0.02, 0.05, fw) * (1.0 - smoothstep(0.12, 0.25, fw));
  if (uTier.z > 0.5 && uRain > 0.02 && rippleFar > 0.0) {
    vec2 cell = floor(p / 2.4);
    vec2 local = p - (cell + 0.5) * 2.4;
    float h = hash12(cell + 91.0);
    vec2 c = (vec2(hash12(cell + 5.0), hash12(cell + 13.0)) - 0.5) * 1.2;
    float age = fract(uTime * (0.5 + 0.5 * h) + h);
    float r = length(local - c);
    float ring = sin((r - age * 1.1) * 18.0) * exp(-abs(r - age * 1.1) * 7.0) * (1.0 - age) * step(h, uRain * 1.1);
    N.xz += normalize(local - c + 1e-4) * ring * 0.3 * rippleFar;
    rainMark += abs(ring) * rippleFar;
  }
  // Disturbance rings (wakes, splashes): foam and a little normal kick.
  float ringFoam = 0.0;
  for (int i = 0; i < MAX_RINGS; i++) {
    if (i >= uRingCount) break;
    vec4 A = uRingA[i];
    vec4 B = uRingB[i];
    float t = A.z / A.w;
    vec2 c = A.xy + B.zw * A.z * 0.5;
    float radius = B.x * (0.6 + 2.2 * sqrt(t));
    float r = length(p - c);
    float band = exp(-pow((r - radius) / (0.18 + 0.35 * t), 2.0));
    float inner = (1.0 - smoothstep(0.0, radius, r)) * (1.0 - t) * 0.6;
    float fade = (1.0 - t) * B.y;
    ringFoam += (band * 0.8 + inner) * fade;
    N.xz += normalize(p - c + 1e-4) * band * fade * 0.12;
  }
  N = normalize(N);
  vec3 V = normalize(cameraPosition - vWorld);
  // A skirt seen from behind (where a neighbouring LOD's surface dips under this tile's rim) is still the surface seen
  // from above; shaded as the underside it drew a dashed dark or white seam along the tile edges.
  bool fromBelow = (!gl_FrontFacing && vSkirt < 1e-4) || uTier2.y > 0.5;
  if (fromBelow) {
    // Looking up from under the surface: Snell's window to the sky, total internal reflection outside it.
    vec3 Nb = -N;
    float c = abs(dot(Nb, V));
    float window = smoothstep(0.645, 0.685, c);
    vec3 deep = uDeep * 0.55 + uScatter * 0.25;
    // the window is the brightest thing under water: the sky squeezed into a cone, lightest at its rim (the horizon)
    vec3 sky = mix(uHorizon, uSky, smoothstep(0.66, 0.75, c)) * 1.25;
    vec3 col = mix(deep * 0.8, sky + uSunColor * pow(max(dot(-V, uSunDir), 0.0), 40.0) * 0.8, window);
    gl_FragColor = vec4(outColor(col), 1.0);
    #ifdef USE_FOG
    // Outside the window the surface mirrors the water below it (total internal reflection): the colour the fog gives
    // the far water, so the underside meets it without a seam (a grey underside once ended in a hard line at the horizon).
    gl_FragColor.rgb = mix(fogColor, gl_FragColor.rgb, window);
    #endif
    #include <fog_fragment>
    return;
  }
  float depthStill = max(vLevel - vBed, 0.0);
  float column = max(vWorld.y - vBed, 0.0);
  // Fresnel (Schlick, water F0 = 0.02) and a sky that brightens towards the horizon. Small still water (a pond, a fen)
  // mirrors more sky than F0 gives (its look's sheen), little at the near side and most towards grazing, so its olive
  // body shows near and in the middle and the far rim takes the sky: with no banks or trees mirrored in it, a dark, murky
  // body would otherwise read as a hole in the lawn from above, and a uniform sheen as a pale slab.
  // The slopes a coarse mesh drops (vLost, their variance) still turn the facets towards the eye and the reflection up
  // the sky, as the waves a finer mesh carries do: without them a coarse tier's sea mirrored the pale horizon.
  // Far out (a few hundred metres on) every wave is finer than a pixel and the normal is flat; open water there still
  // tilts its facets about 0.1 towards the eye (the far field's sea model, which it meets), so it reads darker than the
  // horizon sky instead of a pale band that melts into the haze. Sheltered and still water keep their mirror.
  float farTilt = 0.1 * smoothstep(80.0, 400.0, length(cameraPosition.xz - vWorld.xz)) * smoothstep(0.1, 0.5, vMod);
  float cosV = sqrt(pow2(clamp(dot(N, V), 0.0, 1.0)) + vLost) + farTilt;
  float F = 0.02 + 0.98 * pow(1.0 - min(cosV, 1.0), 5.0);
  F += uLook.z * (1.0 - F) * (1.0 - cosV) * (1.0 - cosV);
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  vec3 sky = mix(uHorizon, uSky, smoothstep(0.0, 0.55, sqrt(R.y * R.y + 4.0 * vLost) + 2.0 * farTilt));
  float sun = pow(max(dot(R, uSunDir), 0.0), 900.0) * 9.0 + pow(max(dot(R, uSunDir), 0.0), 90.0) * 0.18;
  if (uTier2.x > 0.5) sun += step(0.9965, max(dot(R, uSunDir), 0.0)) * mix(vnoise(p * 9.0 + uTime * 3.0), 0.5, smoothstep(0.03, 0.08, fw)) * 4.0;
  vec3 reflection = sky + uSunColor * sun;
  // Rain breaks the mirror: the reflection greys towards the overcast sky.
  reflection = mix(reflection, mix(uHorizon, uSky, 0.3) * 0.85, uRain * 0.35);
  float murk = clamp(uTier2.z + vMurk, 0.0, 1.0);
  // Absorption along the view ray down to the bed; scattering colour from the depth (turquoise shallows, dark deep).
  float path = column / max(0.14, V.y) * (1.0 + murk * 2.5);
  vec3 T = exp(-uAbsorb * path * uClarity);
  float transmit = clamp(dot(T, vec3(0.299, 0.587, 0.114)), 0.0, 1.0);
  // Silt dims every colour alike: murky shallows over pale sand read grey-green, not the clear lagoon's cyan. Only in the
  // shallows (the swash over a beach): over deep water the greyed transmittance let the bed's and the frame's seams show
  // through as dashed dark lines a few tens of metres out.
  T = mix(T, vec3(transmit), vMurk * 0.85 * (1.0 - smoothstep(0.5, 2.5, depthStill)));
  // Shallow turns to deep over several metres of clear sea, but within a metre or two of a murky pond or canal (water
  // clearer than the sea never stretches it: a pool's colour comes from its bed).
  float deepRate = 0.28 * max(uClarity, 1.0) * (1.0 + 2.5 * uTier2.z);
  vec3 scatter = mix(uDeep, uShallow, exp(-depthStill * deepRate)) * mix(vec3(1.0), uScatter, uTier2.z);
  scatter = mix(scatter, uSilt * (0.7 + 0.3 * exp(-depthStill * 0.2)), vMurk * 0.75);
  // Foam: shoreline swash, crests in a fresh wind, and around objects.
  float foam = 0.0;
  if (uTier.y > 0.5) {
    float shore = 1.0 - smoothstep(0.0, 0.55 + 0.4 * calm, column);
    float swash = 0.55 + 0.45 * sin(dot(p, uWindDir) * 0.9 - uTime * 1.3 + vnoise(p * 0.3) * 4.0);
    float n1 = mix(vnoise(p * 1.7 + vec2(uTime * 0.35, -uTime * 0.2)), 0.5, smoothstep(0.15, 0.35, fw));
    float n2 = mix(vnoise(p * 4.3 - vec2(uTime * 0.25, uTime * 0.4)), 0.5, smoothstep(0.06, 0.14, fw));
    float lace = smoothstep(0.42, 0.75, n1 * 0.65 + n2 * 0.35);
    foam += shore * (0.35 + 0.65 * swash) * mix(0.55, 1.0, lace) * step(0.001, depthStill + 0.4) * uLook.x;
    // whitecaps where the waves are big (the open sea), not on a sheltered harbour's or a pond's small ones
    foam += smoothstep(0.55, 1.05, vCrest) * smoothstep(5.0, 10.0, uWind) * smoothstep(0.35, 0.8, vMod) * lace * uTier2.w;
    foam += ringFoam * mix(0.6, 1.0, lace);
    // a lip where the water slaps a wall, a mole or a pillar
    if (uLook.y > 0.0) {
      float lip = 0.0, core = 0.0;
      for (int i = 0; i < MAX_EDGES; i++) {
        if (i >= uEdgeCount) break;
        vec4 E = uEdgeA[i];
        vec2 ab = E.zw - E.xy;
        float h = clamp(dot(p - E.xy, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
        float d = length(p - E.xy - ab * h) - uEdgeR[i];
        // at least a few pixels wide on screen, so a far pillar still shows its ring
        lip = max(lip, 1.0 - smoothstep(0.0, 0.45 + 0.9 * calm + 2.5 * fw, d));
        // and a solid line where the water meets the face, so a wall seen up close has a white join, not a hard seam
        core = max(core, 1.0 - smoothstep(0.04, 0.22 + 1.5 * fw, d));
      }
      float pulse = 0.6 + 0.4 * sin(uTime * 1.9 + dot(p, vec2(0.37, 0.23)) + vnoise(p * 0.5) * 3.0);
      foam += lip * (0.55 + 0.45 * pulse) * mix(0.6, 1.0, lace) * uLook.y;
      foam += core * (0.45 + 0.25 * pulse) * uLook.y;
    }
  } else {
    foam += (1.0 - smoothstep(0.0, 0.3, column)) * 0.5 * uLook.x + ringFoam * 0.5;
  }
  foam = clamp(foam, 0.0, 1.0);
  // Light scattered up out of the water: the sun's share, and under cloud or at night only what the sky gives.
  float skyLum = dot(uSky, vec3(0.2126, 0.7152, 0.0722));
  float light = (0.55 + 0.45 * max(uSunDir.y, 0.0)) * mix(max(skyLum * 1.4, 0.06), 1.0, clamp(uSunStrength, 0.0, 1.0));
  vec3 scatterD = outColor(scatter * light);
  vec3 reflectD = outColor(reflection);
  vec3 foamD = outColor(uFoam * (0.6 + 0.4 * max(uSunDir.y, 0.0)));
  vec3 col;
  float alpha;
  if (uTier.w > 0.5) {
    // Refraction: the frame behind the water, offset along the surface slope, attenuated per channel.
    vec2 uv = gl_FragCoord.xy / uViewport;
    vec2 offset = N.xz * (0.02 + 0.03 * min(column, 3.0)) * (1.0 - F);
    vec3 behind = texture2D(uScene, clamp(uv + offset, vec2(0.001), vec2(0.999))).rgb;
    vec3 Td = linearToOutputTexel(vec4(T, 1.0)).rgb;
    col = behind * Td * (1.0 - F) + scatterD * (1.0 - transmit) * (1.0 - F) + reflectD * F;
    alpha = 1.0;
  } else {
    // No screen copy: the frame behind is blended in, and blending scales it by one number. The bed passes at the
    // weakest channel's transmittance and the rest of its tinted light comes from the body's bed colour, so over the bed
    // it draws, the low tiers match the refracting ones' colour. Alpha covers the brightest channel, so nothing clips.
    vec3 Td = linearToOutputTexel(vec4(T, 1.0)).rgb;
    float tMin = min(Td.r, min(Td.g, Td.b));
    vec3 lit = scatterD * (1.0 - transmit) * (1.0 - F) + reflectD * F + outColor(uBed * light) * (Td - tMin) * (1.0 - F);
    alpha = max(1.0 - tMin * (1.0 - F), max(lit.r, max(lit.g, lit.b)));
    col = lit / max(alpha, 0.001);
  }
  // rain rings catch the overcast sky: a pale ring on any water, dark (a pond) or bright (a pool)
  col = mix(col, mix(reflectD, foamD, 0.45), clamp(rainMark, 0.0, 1.0) * 0.5);
  col = mix(col, foamD, foam * 0.85);
  alpha = max(alpha, foam * 0.85);
  // Fade the waterline a touch so the shore is never a hard seam; still water thins out over a wider band, so the bed's
  // triangles do not draw a jagged waterline.
  alpha *= smoothstep(0.0, mix(0.22, 0.06, calm), column + 0.02);
  gl_FragColor = vec4(col, alpha);
  #include <fog_fragment>
}
`;

/** Default look: tropical-harbour shallows into a dark green-blue deep. Override per body style through materials(). */
// shoreFoam: swash on a sloping shore; edgeFoam: the lip at obstacle edges (walls, moles, pillars). Still water has neither.
// bed: the colour of the bed the game draws under the body (sand, silt, tiles, mud); pass the real one through `looks`.
export const WATER_LOOK = Object.freeze({
  sea: { shallow: '#3fb7a6', deep: '#0b3442', scatter: '#ffffff', absorb: [0.45, 0.11, 0.075], clarity: 1, murk: 0, shoreFoam: 1, edgeFoam: 1, bed: '#b9a57f' },
  harbour: { shallow: '#3b9e93', deep: '#0d3a44', scatter: '#ffffff', absorb: [0.5, 0.14, 0.11], clarity: 1.25, murk: 0.15, shoreFoam: 1, edgeFoam: 0.9, bed: '#5f5d52' },
  canal: { shallow: '#3d7e6e', deep: '#12332f', scatter: '#c9d8b0', absorb: [0.6, 0.24, 0.22], clarity: 1.6, murk: 0.35, shoreFoam: 0.3, edgeFoam: 0.45, bed: '#5d5a4e' },
  river: { shallow: '#4a8c78', deep: '#173c37', scatter: '#d6dcb4', absorb: [0.55, 0.2, 0.18], clarity: 1.4, murk: 0.3, shoreFoam: 0.6, edgeFoam: 0.6, bed: '#6a6450' },
  lake: { shallow: '#4f9a86', deep: '#183f3d', scatter: '#e0e6c0', absorb: [0.5, 0.17, 0.15], clarity: 1.3, murk: 0.2, shoreFoam: 0.45, edgeFoam: 0.4, bed: '#6c6a4c' },
  // olive and clear only in the first hand's depth at the edge, dark green beyond it, with a sky sheen: blue is absorbed
  // first, so the bed seen through turns olive (lighter or clearer, a shallow pond reads as a sunken lawn; darker, or
  // without the sheen, as a hole in it)
  pond: { shallow: '#5f6b2f', deep: '#2f441c', scatter: '#d9d7a1', absorb: [0.42, 0.36, 0.78], clarity: 3.4, murk: 0.45, shoreFoam: 0, edgeFoam: 0.1, bed: '#6c7452', sheen: 0.75 },
  // the deep end bluer than the shallow one
  pool: { shallow: '#5fd3e0', deep: '#1e8fb5', scatter: '#ffffff', absorb: [0.42, 0.08, 0.05], clarity: 0.7, murk: 0, shoreFoam: 0, edgeFoam: 0, bed: '#cfe9ec' },
  // brown-green and opaque within a hand's depth (peat and silt), with a sky sheen
  swamp: { shallow: '#6f6c43', deep: '#55553c', scatter: '#d8c99a', absorb: [0.9, 0.55, 0.7], clarity: 2.6, murk: 0.9, shoreFoam: 0, edgeFoam: 0, bed: '#4f5034', sheen: 0.25 },
});

const color = (THREE, value) => new THREE.Color(value);

/**
 * Builds the water surface for every body of `world`. Options: tile (m), lod distances, spacing per tier, looks per style.
 * Returns { group, material(s), update(camera, dt), setQuality(tier), setLighting(...), prewarm(renderer, camera), stats }.
 */
export function createWaterSurface({
  THREE, world, scene = null, quality = world.quality, tile = 96, looks = {},
  spacing = { minimal: 2, low: 1.5, mid: 1, high: 0.8 }, lodDistance = [56, 150], lodFactor = [1, 2.5, 8], buildBudgetMs = 2.5,
  silt = '#24402f', edgeRange = 160,
} = {}) {
  if (!THREE) throw new TypeError('createWaterSurface needs THREE');
  const group = new THREE.Group();
  group.name = 'Water';
  const sceneTexture = new THREE.FramebufferTexture(1, 1);
  const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  blank.needsUpdate = true;
  const wavesA = new Float32Array(MAX_WAVES * 4), wavesB = new Float32Array(MAX_WAVES * 4);
  const ringA = Array.from({ length: MAX_RINGS }, () => new THREE.Vector4(0, 0, 0, 1));
  const ringB = Array.from({ length: MAX_RINGS }, () => new THREE.Vector4());
  const edgeA = Array.from({ length: MAX_EDGES }, () => new THREE.Vector4());
  const edgeR = new Float32Array(MAX_EDGES);
  const shared = {
    uWaveA: { value: wavesA }, uWaveB: { value: wavesB }, uAmpSum: { value: 0.1 },
    uTime: { value: 0 }, uRain: { value: 0 }, uWind: { value: 0 }, uWindDir: { value: new THREE.Vector2(1, 0) },
    uSky: { value: color(THREE, '#6f9fd8') }, uHorizon: { value: color(THREE, '#c9dcec') },
    uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.2).normalize() }, uSunColor: { value: color(THREE, '#fff4e0') }, uSunStrength: { value: 1 },
    uFoam: { value: color(THREE, '#f4f7f6') }, uRough: { value: 8 },
    uTier: { value: new THREE.Vector4() }, uScene: { value: blank }, uViewport: { value: new THREE.Vector2(1, 1) },
    // Wave filter: near vertex spacing, LOD distances, pixel angle (set from the camera each frame; 60 degrees over 800 px
    // until the first draw).
    uFilter: { value: new THREE.Vector4(1, lodDistance[0], lodDistance[1], 0.00144) },
    uLodFactor: { value: new THREE.Vector3(lodFactor[0], lodFactor[1], lodFactor[2]) },
    uRingA: { value: ringA }, uRingB: { value: ringB }, uRingCount: { value: 0 },
    uEdgeA: { value: edgeA }, uEdgeR: { value: edgeR }, uEdgeCount: { value: 0 }, uSilt: { value: color(THREE, silt) },
  };
  const materials = new Map();
  function materialFor(style) {
    if (materials.has(style)) return materials.get(style);
    const look = { ...(WATER_LOOK[style] ?? WATER_LOOK.lake), ...(looks[style] ?? {}) };
    const material = new THREE.ShaderMaterial({
      name: `Water(${style})`,
      vertexShader: VERTEX, fragmentShader: FRAGMENT,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
        uShallow: { value: color(THREE, look.shallow) }, uDeep: { value: color(THREE, look.deep) },
        uScatter: { value: color(THREE, look.scatter) }, uAbsorb: { value: new THREE.Vector3(...look.absorb) },
        uClarity: { value: look.clarity }, uTier2: { value: new THREE.Vector4(1, 0, look.murk, 1) },
        uBed: { value: color(THREE, look.bed ?? '#8c8770') },
        uLook: { value: new THREE.Vector4(look.shoreFoam ?? 1, look.edgeFoam ?? 1, look.sheen ?? 0, 0) },
      }]),
      fog: true, transparent: true, depthWrite: true, side: THREE.DoubleSide,
    });
    // Shared uniform objects (not copies), so one update reaches every style.
    Object.assign(material.uniforms, shared);
    material.customProgramCacheKey = () => 'gamesystems-water-surface';
    materials.set(style, material);
    return material;
  }

  let tier = quality;
  const tiles = [];
  const budgets = () => world.budgets;

  function buildGeometry(body, x0, z0, x1, z1, step) {
    const nx = Math.max(1, Math.ceil((x1 - x0) / step)), nz = Math.max(1, Math.ceil((z1 - z0) / step));
    const cols = nx + 1, rows = nz + 1;
    const count = cols * rows + 2 * (cols + rows);   // grid + skirt ring
    const pos = new Float32Array(count * 3), bed = new Float32Array(count), mod = new Float32Array(count), skirt = new Float32Array(count);
    const murk = new Float32Array(count);
    let v = 0;
    const put = (x, z, s) => {
      pos[v * 3] = x; pos[v * 3 + 1] = body.level; pos[v * 3 + 2] = z;
      bed[v] = body.bed.height(x, z);
      mod[v] = world.modulation(x, z, body.id);
      murk[v] = world.murk?.(x, z) ?? 0;
      skirt[v] = s;
      return v++;
    };
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) put(Math.min(x1, x0 + c * step), Math.min(z1, z0 + r * step), 0);
    const index = [];
    for (let r = 0; r < nz; r++) for (let c = 0; c < nx; c++) {
      const i = r * cols + c;
      index.push(i, i + cols, i + 1, i + 1, i + cols, i + cols + 1);
    }
    // Skirts: a strip hanging 1 m under each edge hides cracks between neighbouring LODs.
    const edge = (list) => {
      const start = v;
      for (const i of list) put(pos[i * 3], pos[i * 3 + 2], 1);
      for (let k = 0; k + 1 < list.length; k++) index.push(list[k], start + k, list[k + 1], list[k + 1], start + k, start + k + 1);
    };
    edge(Array.from({ length: cols }, (_, c) => c));
    edge(Array.from({ length: cols }, (_, c) => nz * cols + (nx - c)));
    edge(Array.from({ length: rows }, (_, r) => (nz - r) * cols));
    edge(Array.from({ length: rows }, (_, r) => r * cols + nx));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, v * 3), 3));
    g.setAttribute('aBed', new THREE.BufferAttribute(bed.subarray(0, v), 1));
    g.setAttribute('aMod', new THREE.BufferAttribute(mod.subarray(0, v), 1));
    g.setAttribute('aSkirt', new THREE.BufferAttribute(skirt.subarray(0, v), 1));
    g.setAttribute('aMurk', new THREE.BufferAttribute(murk.subarray(0, v), 1));
    g.setIndex(index);
    const margin = 4;
    g.boundingBox = new THREE.Box3(new THREE.Vector3(x0 - margin, body.level - margin - 1, z0 - margin), new THREE.Vector3(x1 + margin, body.level + margin, z1 + margin));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
    return g;
  }

  // Tiles per body; a tile whose bed is above the still level everywhere (dry land inside the shape) is skipped.
  for (const body of world.bodies) {
    const [bx0, bz0, bx1, bz1] = body.shape.bounds;
    const size = Math.max(bx1 - bx0, bz1 - bz0) <= tile * 1.2 ? Math.max(bx1 - bx0, bz1 - bz0) + 0.01 : tile;
    for (let z = bz0; z < bz1 - 1e-6; z += size) for (let x = bx0; x < bx1 - 1e-6; x += size) {
      const x1 = Math.min(bx1, x + size), z1 = Math.min(bz1, z + size);
      let wet = false;
      for (let j = 0; j <= 6 && !wet; j++) for (let i = 0; i <= 6 && !wet; i++) {
        const sx = x + (x1 - x) * i / 6, sz = z + (z1 - z) * j / 6;
        if (body.shape.contains(sx, sz) && body.bed.height(sx, sz) < body.level + 0.6) wet = true;
      }
      if (!wet) continue;
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), materialFor(body.style));
      mesh.name = `Water:${body.id}`;
      mesh.matrixAutoUpdate = false;
      mesh.renderOrder = 2;
      const t = { body, x0: x, z0: z, x1, z1, mesh, lods: [null, null, null], lod: -1, cx: (x + x1) / 2, cz: (z + z1) / 2, half: Math.hypot(x1 - x, z1 - z) / 2 };
      tiles.push(t);
      group.add(mesh);
    }
  }
  if (tiles.length) {
    // The first tile drawn in a frame reads the viewport and the camera's pixel angle (wave filter) and, on mid / high,
    // copies the frame behind the water for refraction.
    let copiedFrame = -1, viewFrame = -1, frameId = 0;
    const size = new THREE.Vector2();
    for (const t of tiles) {
      t.mesh.onBeforeRender = (renderer, _scene, cam) => {
        if (viewFrame !== frameId) {
          viewFrame = frameId;
          renderer.getDrawingBufferSize(size);
          shared.uViewport.value.set(size.x, size.y);
          const fy = cam?.isPerspectiveCamera ? cam.projectionMatrix.elements[5] : 0;
          if (fy > 0 && size.y > 0) shared.uFilter.value.w = 2 / (fy * size.y);
        }
        if (shared.uTier.value.w < 0.5 || copiedFrame === frameId) return;
        copiedFrame = frameId;
        if (sceneTexture.image.width !== size.x || sceneTexture.image.height !== size.y) {
          sceneTexture.image.width = size.x; sceneTexture.image.height = size.y;
          sceneTexture.dispose();
        }
        renderer.copyFramebufferToTexture(sceneTexture);
        shared.uScene.value = sceneTexture;
      };
    }
    group.userData.nextFrame = () => { frameId++; };
  }

  const coarse = () => spacing[tier] ?? 1;
  function geometryFor(t, lod) {
    if (!t.lods[lod]) t.lods[lod] = buildGeometry(t.body, t.x0, t.z0, t.x1, t.z1, coarse() * lodFactor[lod]);
    return t.lods[lod];
  }
  // Start every tile at its coarsest LOD (cheap), so nothing is ever missing.
  for (const t of tiles) { t.mesh.geometry = geometryFor(t, 2); t.lod = 2; }

  function applyTier() {
    const b = budgets();
    shared.uTier.value.set(b.detailNormals, b.foam, b.ripples, b.refraction);
    shared.uFilter.value.x = coarse();
    for (const m of materials.values()) m.uniforms.uTier2.value.x = b.sparkle;
  }
  applyTier();

  let lastCamera = null;
  const counters = { builds: 0 };
  const nearEdges = [];
  function update(camera, dt = 0) {
    lastCamera = camera;
    group.userData.nextFrame?.();
    world.waveUniforms(world.time, wavesA, wavesB);
    let ampSum = 0;
    for (let i = 0; i < MAX_WAVES; i++) ampSum += wavesB[i * 4];
    shared.uAmpSum.value = ampSum;
    shared.uTime.value = world.time % 3600;
    shared.uRain.value = world.rain;
    const [wx, wz] = world.wind;
    const ws = Math.hypot(wx, wz);
    shared.uWind.value = ws;
    if (ws > 0.01) shared.uWindDir.value.set(wx / ws, wz / ws);
    // Rings: the newest disturbances near the camera.
    const list = world.disturbances;
    let n = 0;
    for (let i = list.length - 1; i >= 0 && n < MAX_RINGS; i--) {
      const d = list[i];
      const age = world.time - d.time;
      if (age < 0 || age > d.life) continue;
      if (camera && Math.hypot(d.x - camera.position.x, d.z - camera.position.z) > 120) continue;
      ringA[n].set(d.x, d.z, age, d.life);
      ringB[n].set(d.radius, d.strength, d.vx, d.vz);
      n++;
    }
    shared.uRingCount.value = n;
    // Foam lips: the obstacle edges nearest the camera (within edgeRange), nearest first.
    const edges = world.edges ?? [];
    let m = 0;
    if (camera && edges.length) {
      const cx = camera.position.x, cz = camera.position.z;
      nearEdges.length = 0;
      for (const e of edges) {
        const abx = e[2] - e[0], abz = e[3] - e[1], len2 = abx * abx + abz * abz;
        const h = len2 > 0 ? Math.min(1, Math.max(0, ((cx - e[0]) * abx + (cz - e[1]) * abz) / len2)) : 0;
        const d = Math.hypot(cx - e[0] - abx * h, cz - e[1] - abz * h) - e[4];
        if (d < edgeRange) nearEdges.push([d, e]);
      }
      if (nearEdges.length > MAX_EDGES) nearEdges.sort((a, b) => a[0] - b[0]);
      for (; m < MAX_EDGES && m < nearEdges.length; m++) {
        const e = nearEdges[m][1];
        edgeA[m].set(e[0], e[1], e[2], e[3]);
        edgeR[m] = e[4];
      }
    }
    shared.uEdgeCount.value = m;
    if (camera) {
      // LOD per tile from the camera's horizontal distance; build at most a few geometries per frame.
      const started = typeof performance !== 'undefined' ? performance.now() : 0;
      let built = 0;
      for (const t of tiles) {
        const d = Math.max(0, Math.hypot(t.cx - camera.position.x, t.cz - camera.position.z) - t.half);
        const want = d < lodDistance[0] ? 0 : d < lodDistance[1] ? 1 : 2;
        if (want === t.lod) continue;
        if (!t.lods[want]) {
          const now = typeof performance !== 'undefined' ? performance.now() : 0;
          if (built > 0 && now - started > buildBudgetMs) continue;
          built++; counters.builds++;
        }
        t.mesh.geometry = geometryFor(t, want);
        t.lod = want;
        if (t.stale && t.stale !== t.mesh.geometry) { t.stale.dispose(); t.stale = null; }
      }
    }
    void dt;
  }

  function setQuality(next) {
    if (next !== tier) {
      tier = next;
      // New vertex spacing: every LOD is rebuilt lazily within the frame budget; the geometry in use stays until replaced.
      for (const t of tiles) {
        for (let i = 0; i < 3; i++) { const g = t.lods[i]; if (g && g !== t.mesh.geometry) g.dispose(); t.lods[i] = null; }
        t.stale = t.mesh.geometry;
        t.lod = -1;
      }
    }
    applyTier();
  }

  return {
    group, materials, uniforms: shared, tiles,
    update, setQuality, applyTier,
    get camera() { return lastCamera; },
    /** Sun direction (towards the sun), sun colour, sky zenith and horizon colours (linear, THREE.Color or hex). */
    setLighting({ sunDirection, sunColor, sky, horizon, sunStrength } = {}) {
      if (Number.isFinite(sunStrength)) shared.uSunStrength.value = sunStrength;
      if (sunDirection) shared.uSunDir.value.set(sunDirection[0] ?? sunDirection.x, sunDirection[1] ?? sunDirection.y, sunDirection[2] ?? sunDirection.z).normalize();
      if (sunColor !== undefined) shared.uSunColor.value.set(sunColor);
      if (sky !== undefined) shared.uSky.value.set(sky);
      if (horizon !== undefined) shared.uHorizon.value.set(horizon);
    },
    setUnderwater(on) { for (const m of materials.values()) m.uniforms.uTier2.value.y = on ? 1 : 0; },
    stats() {
      let vertices = 0;
      for (const t of tiles) vertices += t.mesh.geometry.attributes.position?.count ?? 0;
      return { tiles: tiles.length, builds: counters.builds, vertices };
    },
    dispose() {
      for (const t of tiles) { for (const g of t.lods) g?.dispose(); group.remove(t.mesh); }
      for (const m of materials.values()) m.dispose();
      sceneTexture.dispose(); blank.dispose();
      scene?.remove(group);
    },
  };
}
