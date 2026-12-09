// The three.js side of the far field: instanced massing batches (one draw per macro cell, the facade shader on them),
// one batch of pitched roofs, the horizon land and sea, and night street lights as point sprites. Takes THREE as an
// argument. Tier changes rebuild the batches from the data already held (no new data, a few ms).
//
//   const far = createFarField({ THREE, parent: scene, facades });   // facades: the facades kit runtime (createFacades)
//   far.setContent({ masses, lights, terrain });                      // massing.js / region.js / terrain.js output
//   far.setTier('HIGH');
//   far.setNearTiles(shownTileIds);   // city masses of the near tiles being drawn are not drawn (the real buildings are)
//   far.setFocus(x, z, nearRadius);   // ... or, for masses without a tile, by distance; it also fades the near lights
//   far.update({ camera, renderer, fog, clearFar, dark });            // once per frame before render
import { patchFacadeMaterial } from '../facades/shader.js';
import { facadeAttributes } from '../facades/runtime.js';
import { STRIDE, packFacade } from '../facades/params.js';
import { groupByCell } from './massing.js';
import { beaconsOf } from './forms.js';
import { FAR_HAZE_GLSL } from './fog.js';

/**
 * Per tier: city = macro cell size the playable city's masses are batched by (Infinity: one batch), region = cell size of
 * the region masses (0: none), cityReach / regionReach / houseReach = how far from the city centre masses are kept,
 * treeReach = how far tree clumps (region type `trees`) are kept, minRegionHeight = region masses lower than this are
 * dropped (except houses inside houseReach), gables = draw pitched
 * roofs, lights = night point sprites, sea = separate sea mesh (else the sea is painted into the land mesh), aerial = the
 * clear-day haze length in metres (1 - exp(-d / aerial)), far = camera far plane, mergeBelow = region cells with fewer
 * masses than this share one batch, single = everything in one batch (with the sea painted into the land), detail = keep
 * roof plant (forms.js), thin = the height (m) over which the haze thins (0: a uniform haze).
 * Draws at most (before frustum culling): HIGH 18, MEDIUM 14, LOW 8, MINIMAL 3. The horizon sky band is drawn with the
 * land (the same mesh), the aviation lights with the street lights.
 */
export const FAR_TIERS = Object.freeze({
  HIGH: Object.freeze({ city: 768, region: 3072, mergeBelow: 160, cityReach: 4000, regionReach: 9800, houseReach: 4200, treeReach: 3000, minRegionHeight: 0, gables: true, lights: true, sea: true, detail: true, aerial: 5200, thin: 900, far: 16000, maxDraws: 18 }),
  MEDIUM: Object.freeze({ city: 768, region: 3072, mergeBelow: 280, cityReach: 3000, regionReach: 7000, houseReach: 2800, treeReach: 3000, minRegionHeight: 9, gables: true, lights: true, sea: true, detail: true, aerial: 4200, thin: 900, far: 12000, maxDraws: 14 }),
  LOW: Object.freeze({ city: Infinity, region: 6144, mergeBelow: 600, cityReach: 2000, regionReach: 4200, houseReach: 1500, treeReach: 2200, minRegionHeight: 14, gables: false, lights: true, sea: true, detail: false, aerial: 4200, thin: 900, far: 8000, maxDraws: 8 }),
  MINIMAL: Object.freeze({ single: true, city: Infinity, region: 0, cityReach: 1800, regionReach: 3800, houseReach: 0, treeReach: 2000, minRegionHeight: 12, gables: false, lights: true, sea: false, detail: false, aerial: 4400, thin: 900, far: 7000, maxDraws: 3 }),
});

// The far field's aerial perspective: the haze thins with height (farAerial.z, 0 = uniform), so a tower's top stands out
// of the haze its base sits in, and the colour drains and shifts towards the haze colour per channel (farHaze, fog.js),
// as the near field's fog does at the same optical depth; both add the street-level layer (farGround).
const AERIAL_FOG = /* glsl */`
#ifdef USE_FOG
  gl_FragColor.rgb = farHaze( gl_FragColor.rgb, fogColor, ( max( vFogDepth, 0.0 ) * farThinning( cameraPosition.y, vFarWorld.x, farAerial.z )
    + farGround( cameraPosition.y, max( vFogDepth, 0.0 ) ) ) / farAerial.x );
  // Whatever reaches the horizon sky band's radius has turned to the haze it meets there (no line along the band).
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, smoothstep( 0.62, 0.97, vFarWorld.y / max( farSkyBand.x, 1.0 ) ) * step( 1.0, farSkyBand.x ) );
#endif
`;

// The horizon sky band: a ring of quads round the camera at elevations SKY_ROWS (radians), opaque, from the haze colour at
// and below the horizon up to the sky colour at SKY_TOP. The sky is a flat clear colour; without the band the haze the
// far field fades into would meet it at a hard edge (or, when they are the same colour, read as a flat wall).
export const SKY_TOP = 0.42;
/** The elevation (radians) where the horizon band has become the sky: SKY_TOP by day, half of it at full dark (0..1). */
export const skyBandTop = (dark = 0) => SKY_TOP * (1 - 0.5 * Math.min(1, Math.max(0, dark)));
export const SKY_ROWS = Object.freeze([-0.35, -0.03, 0, 0.02, 0.05, 0.1, 0.17, 0.27, SKY_TOP]);
const SKY_SEGMENTS = 64;

const ROOF_VARYINGS = /* glsl */`
varying vec4 vFarRoof;
varying vec3 vFarRoofW;
`;

const SEA_LOOK = /* glsl */`
uniform vec4 farSeaRect;
uniform float farSeaBand;
uniform float farSlopeBand;
uniform vec3 farSeaDeep;
uniform vec3 farSeaShallow;
uniform float farSeaShallowShare;
uniform vec3 farSeaSky;
uniform vec3 farSeaHorizon;
uniform vec3 farSunDir;
uniform vec3 farSunColor;
uniform float farSunStrength;
vec3 farSeaOut( vec3 linear ) {
  #ifdef TONE_MAPPING
  linear = toneMapping( linear );
  #endif
  return linearToOutputTexel( vec4( linear, 1.0 ) ).rgb;
}
// The open sea's colour seen from the camera at world point w (the water kit's model, in the output colour space).
// A far sea is not a mirror: its waves tilt the facets that face the camera up to it (about 0.1 of slope), so at grazing
// angles it reflects less, and higher (bluer, darker) sky than the horizon. It reads darker than the sky at the horizon
// line, as a real one does, instead of a pale band that melts into the haze. The water kit's near water takes the same
// tilt a few hundred metres out, so the painted sea (MINIMAL's land mesh) and the sea mesh both take the full slope where
// they meet it (farSlopeBand 0; a band > 0 brings it in over that many metres past the near water's rectangle).
float farSeaHash( vec2 p ) { p = fract( p * vec2( 0.1031, 0.1030 ) ); p += dot( p, p.yx + 33.33 ); return fract( ( p.x + p.y ) * p.x ); }
float farSeaNoise( vec2 p ) {
  vec2 i = floor( p ), f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( farSeaHash( i ), farSeaHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( farSeaHash( i + vec2( 0.0, 1.0 ) ), farSeaHash( i + 1.0 ), f.x ), f.y );
}
vec3 farSeaColour( vec3 w ) {
  vec2 farOut2 = max( farSeaRect.xy - w.xz, w.xz - farSeaRect.zw );
  float farPast = max( farOut2.x, farOut2.y );
  // The near water's own ramp (the water kit's farTilt: 80 to 400 m from the camera), so the two agree wherever the
  // painted sea shows through between the near water's tiles.
  float farD = length( cameraPosition.xz - w.xz );
  float farSlope = 0.1 * ( farSlopeBand > 0.0 ? smoothstep( 0.0, farSlopeBand, farPast ) : 1.0 ) * smoothstep( 80.0, 400.0, farD );
  // Wave texture: swells and calm patches vary the slope, in cells that grow with the distance (two octaves, blended by
  // log2 of it) so they stay a few pixels deep and read as the long horizontal streaks of a real far sea.
  float farLod = log2( max( farD, 50.0 ) / 50.0 );
  vec2 farP = w.xz / ( 6.0 * exp2( floor( farLod ) ) );
  farSlope *= 0.55 + 0.9 * mix( farSeaNoise( farP ), farSeaNoise( farP * 0.5 ), fract( farLod ) );
  // The shelf's body colour: shallower (greener) water near the near water's rectangle, open-sea deep 1.5 km past it.
  vec3 farBody = mix( farSeaDeep, farSeaShallow, farSeaShallowShare * ( 1.0 - smoothstep( 0.0, 1500.0, farPast ) ) );
  vec3 farV = normalize( cameraPosition - w );
  float farCos = clamp( farV.y + farSlope, 0.0, 1.0 );
  float farF = 0.02 + 0.98 * pow( 1.0 - farCos, 5.0 );
  vec3 farR = normalize( vec3( - farV.x, abs( farV.y ) + 2.0 * farSlope, - farV.z ) );
  vec3 farSky = mix( farSeaHorizon, farSeaSky, smoothstep( 0.0, 0.55, farR.y ) );
  float farS = max( dot( farR, farSunDir ), 0.0 );
  // Light scattered up out of the water (the water kit's): the sun's share, at night only what the sky gives.
  float farLight = ( 0.55 + 0.45 * max( farSunDir.y, 0.0 ) ) * mix( max( dot( farSeaSky, vec3( 0.2126, 0.7152, 0.0722 ) ) * 1.4, 0.06 ), 1.0,
    clamp( farSunStrength, 0.0, 1.0 ) );
  // Mixed in the output colour space, like the water kit: this runs after the tone mapping and the colour space conversion.
  return mix( farSeaOut( farBody * 0.8 * farLight ),
    farSeaOut( farSky + farSunColor * ( pow( farS, 900.0 ) * 9.0 + pow( farS, 90.0 ) * 0.18 ) ), farF );
}
`;
const SEA_HEAD = 'varying vec3 vFarSeaW;\n' + SEA_LOOK;

const HIDE_HEAD = /* glsl */`
attribute float farGroup;
uniform vec3 farFocus;
varying vec2 vFarWorld;
`;
// City masses the near field draws collapse to a point (outside the clip volume). farGroup: 0 always drawn, 1 hidden
// within farFocus.z of the focus, 2 hidden (its near tile is drawn; setNearTiles), -1 a tree clump (always drawn; see
// TREE_SHAPE).
// A tree clump's box tapers into a canopy: full width a third of the way up, narrowing to under half at the top and a
// little at the foot, so a far wood has a soft, uneven top line instead of a row of boxes (and no roof tone on top).
const TREE_SHAPE = /* glsl */`
#ifdef USE_INSTANCING
  if ( farGroup < -0.5 ) {
    float farUp = position.y + 0.5;
    transformed.xz *= mix( 0.82, 1.0, smoothstep( 0.0, 0.33, farUp ) ) * mix( 1.0, 0.42, smoothstep( 0.33, 1.0, farUp ) );
  }
#endif
`;
const HIDE_BODY = /* glsl */`
{
#ifdef USE_INSTANCING
  vec3 farWp = ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).xyz;
#else
  vec3 farWp = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
#endif
  vFarWorld = vec2( farWp.y, distance( farWp, cameraPosition ) );
}
#ifdef USE_INSTANCING
  if ( farGroup > 1.5 ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
  else if ( farGroup > 0.5 ) {
    vec2 farCentre = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xz;
    if ( distance( farCentre, farFocus.xy ) < farFocus.z ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
  }
#endif
`;

/** Light kinds (the `tone` attribute): sodium, warm LED, neutral LED street lamps; red aviation lights. */
export const LIGHT_TONES = Object.freeze({ sodium: 0, warm: 1, neutral: 2, aviation: 3 });

/**
 * A street lamp's kind: chosen per ~400 m neighbourhood (about 55 % sodium, 30 % warm LED, 15 % neutral LED: a district
 * was relit at one time), with one lamp in eight from another batch.
 */
export function lampTone(x, z, i = 0) {
  const h = (a, b) => {
    let k = Math.imul(a, 73856093) ^ Math.imul(b, 19349663);
    k = Math.imul(k ^ (k >>> 16), 0x85ebca6b); k = Math.imul(k ^ (k >>> 13), 0xc2b2ae35);
    return ((k ^ (k >>> 16)) >>> 0) / 4294967296;
  };
  const cell = h(Math.floor(x / 400), Math.floor(z / 400));
  const odd = ((Math.imul(i + 1, 2654435761) >>> 0) / 4294967296) < 0.125;
  const pick = odd ? (cell + 0.5) % 1 : cell;
  return pick < 0.55 ? LIGHT_TONES.sodium : pick < 0.85 ? LIGHT_TONES.warm : LIGHT_TONES.neutral;
}

/** The pitched-roof prism: base on y = 0, ridge at y = 1 along local x, eaves at z = +-0.5. */
export function gableGeometry(THREE) {
  const shape = new THREE.Shape().moveTo(-0.5, 0).lineTo(0.5, 0).lineTo(0, 1).closePath();
  return new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false }).translate(0, 0, -0.5).rotateY(Math.PI / 2);
}

/** Pick the masses a tier keeps. */
export function tierMasses(masses, settings, centre = [0, 0]) {
  const keep = [];
  const [cx, cz] = centre;
  for (const m of masses) {
    if (m.kind === 'gable' && !settings.gables) continue;
    if (m.detail && settings.detail === false) continue;
    const d = Math.hypot(m.x - cx, m.z - cz);
    if (m.group === 'city') { if (d <= settings.cityReach) keep.push(m); continue; }
    if (!settings.region && !settings.single) continue;
    if (d > settings.regionReach) continue;
    if (m.type === 'trees') { if (d <= (settings.treeReach ?? settings.houseReach)) keep.push(m); continue; }
    const house = m.type === 'house' || m.type === 'roof';
    // A piece of a tall building (crown, spire) goes by the whole building's height (forms.js `h`).
    if (m.type !== 'deck' && (house ? d > settings.houseReach : (m.h ?? m.y1 - m.y0) < settings.minRegionHeight)) continue;
    keep.push(m);
  }
  return keep;
}

/**
 * Plans the batches of a tier: [{ key, kind: 'box'|'gable', masses }]. City masses by `settings.city` cells (Infinity: one
 * batch), region masses by `settings.region` cells with the sparse ones (under `mergeBelow`) sharing a batch, every pitched
 * roof in one batch; `single` puts every box in one batch.
 */
export function planBatches(masses, settings) {
  const batches = [];
  const boxes = masses.filter(m => m.kind !== 'gable');
  const gables = masses.filter(m => m.kind === 'gable');
  if (settings.single) {
    if (boxes.length) batches.push({ key: 'all', kind: 'box', masses: boxes });
  } else {
    const city = boxes.filter(m => m.group === 'city');
    if (settings.city === Infinity) { if (city.length) batches.push({ key: 'city', kind: 'box', masses: city }); }
    else for (const [key, list] of groupByCell(city, settings.city)) batches.push({ key: `city:${key}`, kind: 'box', masses: list });
    if (settings.region) {
      const rest = [], cells = [];
      for (const [key, list] of groupByCell(boxes.filter(m => m.group !== 'city'), settings.region)) {
        if (list.length < (settings.mergeBelow ?? 0)) rest.push(...list);
        else cells.push({ key: `region:${key}`, kind: 'box', masses: list });
      }
      // Within the tier's draw budget (the land, sea and lights draw besides the batches): the sparsest cells beyond it
      // join the shared batch.
      if (settings.maxDraws) {
        const fixed = 1 + (settings.sea ? 1 : 0) + (settings.lights ? 1 : 0) + (gables.length ? 1 : 0) + batches.length;
        cells.sort((a, b) => b.masses.length - a.masses.length);
        while (cells.length && fixed + cells.length + (rest.length ? 1 : 0) > settings.maxDraws) rest.push(...cells.pop().masses);
      }
      batches.push(...cells);
      if (rest.length) batches.push({ key: 'region:rest', kind: 'box', masses: rest });
    }
  }
  if (gables.length) batches.push({ key: 'gables', kind: 'gable', masses: gables });
  return batches;
}

/**
 * centre: the playable city's centre (reach is measured from it); seaLevel: the height of the far sea (the near water's
 * sea level, so the two meet). Masses with a `tile` key hand over by tile (setNearTiles), the rest by distance (setFocus).
 * nearSea: { rect: [x0, z0, x1, z1], band } when the game draws its own water over that rectangle: the far sea is then
 * drawn over the near water's last `band` metres, fading in towards the rectangle's edge, so the two shaders never meet
 * at a hard line. Without it the far sea stays behind any near water at the same level.
 */
export function createFarField({ THREE, parent, facades = null, tier = 'HIGH', tiers = FAR_TIERS, centre = [0, 0], seaLevel = 0, nearSea = null }) {
  const root = new THREE.Group();
  root.name = 'Far field';
  root.matrixAutoUpdate = root.matrixWorldAutoUpdate = false;
  parent.add(root);
  const shared = {
    farFocus: { value: new THREE.Vector3(0, 0, 0) },
    // x haze length, y dark (0 day .. 1 night), z thinning height (0 uniform), w time (s: the aviation lights' flash)
    farAerial: { value: new THREE.Vector4(5000, 0, 0, 0) },
    // The horizon sky band (drawn with the land): the sky colour it fades up into (the clear colour); x its radius (0: not
    // drawn), y the elevation (radians) where it has become the sky.
    farSkyColor: { value: new THREE.Color(0, 0, 0) },
    farSkyBand: { value: new THREE.Vector2(0, SKY_TOP) },
  };
  // Far facades skip the parallax rooms and the normal fetches (a pixel there is a whole storey) and keep the rest.
  const farTier = { value: new THREE.Vector4(0, 0, 0.8, 0) };
  const hook = (material, key, extra = () => {}) => {
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, shared);
      extra(shader);
      shader.vertexShader = HIDE_HEAD + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n${TREE_SHAPE}`)
        .replace('#include <project_vertex>', `#include <project_vertex>\n${HIDE_BODY}`);
      shader.fragmentShader = 'uniform vec4 farAerial;\nuniform vec3 farSkyColor;\nuniform vec2 farSkyBand;\nvarying vec2 vFarWorld;\n' + FAR_HAZE_GLSL + shader.fragmentShader.replace('#include <fog_fragment>', AERIAL_FOG);
    };
    material.customProgramCacheKey = () => `far-field-2|${key}`;
    return material;
  };
  // Roofs and ground contact: a flat top takes a roof tone (bitumen, gravel, pale membrane, green) per building with a
  // few rooftop plant blocks, and the walls darken over their lowest metres, so a far block reads as a building with a
  // roof standing on the ground rather than one pale box. Only on masses without facade numbers: with them the facade
  // shader draws the same roof and wall as the near building, so the hand-off keeps its colour.
  const roofs = shader => {
    shader.vertexShader = ROOF_VARYINGS + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vFarRoof = vec4( instanceMatrix[3].xz, ( position.y + 0.5 ) * length( instanceMatrix[1].xyz ), farGroup < -0.5 ? 0.5 : objectNormal.y );
  vFarRoofW = ( modelMatrix * instanceMatrix * vec4( position, 1.0 ) ).xyz;
#else
  vFarRoof = vec4( 0.0, 0.0, 99.0, objectNormal.y );
  vFarRoofW = ( modelMatrix * vec4( position, 1.0 ) ).xyz;
#endif`);
    shader.fragmentShader = ROOF_VARYINGS + shader.fragmentShader.replace('#include <lights_physical_fragment>', `{
  float farRh = fract( sin( dot( floor( vFarRoof.xy ), vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
  vec3 farRoof = farRh < 0.42 ? vec3( 0.075, 0.075, 0.08 ) : farRh < 0.74 ? vec3( 0.26, 0.25, 0.235 )
    : farRh < 0.9 ? vec3( 0.48, 0.48, 0.46 ) : vec3( 0.13, 0.17, 0.13 );
  vec2 farCell = floor( vFarRoofW.xz / 5.0 );
  float farPlant = step( 0.86, fract( sin( dot( farCell, vec2( 39.35, 11.13 ) ) ) * 24634.6345 ) );
  float farPx = length( fwidth( vFarRoofW.xz ) );
  farRoof = mix( farRoof, vec3( 0.42, 0.42, 0.41 ), farPlant * ( 1.0 - smoothstep( 2.5, 6.0, farPx ) ) * 0.8 );
  float farTop = smoothstep( 0.96, 0.99, vFarRoof.w );
  diffuseColor.rgb = mix( diffuseColor.rgb, farRoof, farTop );
  float farWall = 1.0 - smoothstep( 0.15, 0.3, abs( vFarRoof.w ) );
  diffuseColor.rgb *= 1.0 - 0.38 * farWall * ( 1.0 - smoothstep( 0.0, 7.0, vFarRoof.z ) );
}
#include <lights_physical_fragment>`);
  };
  const massMaterial = hook(new THREE.MeshStandardMaterial({ roughness: 0.9 }), 'mass');
  if (facades) patchFacadeMaterial(massMaterial, { ...facades.uniforms, fcTier: farTier });
  const plainMaterial = hook(new THREE.MeshStandardMaterial({ roughness: 0.9 }), 'plain', roofs);
  const geometries = { box: new THREE.BoxGeometry(), gable: gableGeometry(THREE) };

  // Land: vertex colours, a procedural patchwork of fields, lots and tree cover that fades to its mean with distance.
  const landMaterial = hook(new THREE.MeshLambertMaterial({ vertexColors: true }), 'land', shader => {
    shader.vertexShader = 'uniform vec2 farSkyBand;\nattribute float farSky;\nvarying float vFarSky;\nvarying vec3 vFarW;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
// With a sky dome (farSkyBand.y 0) the band stops at the horizon: the rows above it fold down onto it and the dome draws
// the gradient from the same haze colour up.
float farE = farSkyBand.y > 0.0 ? farSky : min( farSky, 0.0 );
vFarSky = farSky > -9.0 ? farE : farSky;
// A sky band vertex (farSky = its elevation, position.xz its direction) sits farSkyBand.x from the camera (the land's
// model matrix is the identity); at radius 0 the band collapses to a point and draws nothing.
if ( farSky > -9.0 ) transformed = cameraPosition + vec3( position.x * cos( farE ), sin( farE ), position.z * cos( farE ) ) * farSkyBand.x;
vFarW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`);
    // The painted sea (tiers without the sea mesh) takes the sea mesh's colour model: farSky -20 marks its vertices.
    Object.assign(shader.uniforms, seaLook, { farSeaRect: seaRect, farSeaBand: seaBand, farSlopeBand: { value: 0 } });
    shader.fragmentShader = SEA_LOOK + `varying vec3 vFarW;
varying float vFarSky;
float farHash( vec2 p ) { p = fract( p * vec2( 0.1031, 0.1030 ) ); p += dot( p, p.yx + 33.33 ); return fract( ( p.x + p.y ) * p.x ); }
float farNoise( vec2 p ) { vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( farHash( i ), farHash( i + vec2( 1, 0 ) ), f.x ), mix( farHash( i + vec2( 0, 1 ) ), farHash( i + vec2( 1, 1 ) ), f.x ), f.y ); }
` + shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
{
  vec2 farP = vFarW.xz;
  float farPx = length( fwidth( farP ) );
  // Field and lot patchwork (~150 m), then tree and roof speckle (~12 m), each fading out once it is under a pixel.
  float patchwork = farNoise( floor( farP / 140.0 ) * 1.7 + 0.5 );
  float speckle = farNoise( farP / 11.0 ) * 0.6 + farNoise( farP / 4.3 ) * 0.4;
  float fade1 = 1.0 - smoothstep( 40.0, 160.0, farPx );
  float fade2 = 1.0 - smoothstep( 2.0, 9.0, farPx );
  diffuseColor.rgb *= 1.0 + ( patchwork - 0.5 ) * 0.32 * fade1 + ( speckle - 0.5 ) * 0.5 * fade2;
}`).replace('#include <fog_fragment>', `if ( vFarSky < -10.01 ) gl_FragColor.rgb = mix( gl_FragColor.rgb, farSeaColour( vFarW ), clamp( - 10.0 - vFarSky, 0.0, 10.0 ) * 0.1 );
#include <fog_fragment>
if ( vFarSky > -9.0 ) {
  float farT = clamp( ( 1.0 - exp( - max( vFarSky, 0.0 ) * 9.0 ) ) / max( 1.0 - exp( - farSkyBand.y * 9.0 ), 1e-4 ), 0.0, 1.0 );
#ifdef USE_FOG
  gl_FragColor = vec4( mix( fogColor, farSkyColor, farT ), 1.0 );
#else
  gl_FragColor = vec4( farSkyColor, 1.0 );
#endif
}`);
  });
  // Sea: deep water that turns to the sky colour at grazing angles (Fresnel), with the sun's highlight from the standard BRDF.
  // Behind any near water it overlaps (the near sea is drawn by the game at the same level), or with nearSea over that
  // water's last band. The game should leave its water deep over the ring (no far floor near its surface): a water shader
  // that reads the depth behind it would see a shallow column there.
  const blend = nearSea?.rect && nearSea.band > 0;
  const seaRect = { value: new THREE.Vector4(...(nearSea?.rect ?? [0, 0, 0, 0])) }, seaBand = { value: nearSea?.band ?? 0 };
  // The colour model is the water kit's open sea (extensions/water three-surface.js): deep scattering colour, mirrored sky
  // (horizon to zenith) by Schlick Fresnel, the sun's glint. setSeaLighting feeds it the same sky, horizon and sun as the
  // game's water, so the far sea continues the near water's colour instead of meeting it at a grey band.
  const seaLook = {
    farSeaDeep: { value: new THREE.Color('#0b3442') }, farSeaShallow: { value: new THREE.Color('#3fb7a6') }, farSeaShallowShare: { value: 0 },
    farSeaSky: { value: new THREE.Color('#6f9fd8') },
    farSeaHorizon: { value: new THREE.Color('#c9dcec') }, farSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.2).normalize() },
    farSunColor: { value: new THREE.Color('#fff4e0') }, farSunStrength: { value: 1 },
  };
  const seaMaterial = hook(new THREE.MeshStandardMaterial({ color: '#1d4a5a', roughness: 0.12, metalness: 0, polygonOffset: true,
    // Behind the near water, or (blending) just in front of it, by more than its waves.
    polygonOffsetFactor: blend ? -2 : 2, polygonOffsetUnits: blend ? -8 : 8, transparent: blend, depthWrite: !blend }), blend ? 'sea-blend' : 'sea', shader => {
    Object.assign(shader.uniforms, seaLook, { farSeaRect: seaRect, farSeaBand: seaBand, farSlopeBand: { value: 0 } });
    shader.vertexShader = 'varying vec3 vFarSeaW;\n' + shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nvFarSeaW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    shader.fragmentShader = SEA_HEAD +
      shader.fragmentShader.replace('#include <fog_fragment>', `gl_FragColor.rgb = farSeaColour( vFarSeaW );
#include <fog_fragment>${blend ? `
{
  // Signed distance past the near water's rectangle (negative inside it): fade in over its last farSeaBand metres.
  vec2 farOut = max( farSeaRect.xy - vFarSeaW.xz, vFarSeaW.xz - farSeaRect.zw );
  // Never over the water round the camera, where the near water's waves and foam are the detail.
  float farA = smoothstep( - farSeaBand, 0.0, max( farOut.x, farOut.y ) )
    * smoothstep( 0.12 * farSeaBand, 0.4 * farSeaBand, length( vFarSeaW.xz - cameraPosition.xz ) );
  if ( farA < 0.004 ) discard;
  gl_FragColor.a = farA;
}` : ''}`);
  });

  // Night street lights: point sprites, a few pixels at most, hidden where the real lamps stand. tone (LIGHT_TONES): the
  // lamp kind, chosen per neighbourhood (a district keeps its sodium or its LEDs), 3 = an aviation light on a tall
  // building's top (red, a slow blink in step with its district, seen from further and never hidden by the near field). The glow saturates softly
  // (1 - exp) instead of adding past white, so a dense street reads as a warm line, not a white smear.
  const lightMaterial = new THREE.ShaderMaterial({
    uniforms: { ...shared, farPixels: { value: 900 } },
    vertexShader: /* glsl */`
      uniform vec3 farFocus;
      uniform vec4 farAerial;
      uniform float farPixels;
      attribute float tone;
      varying float vGlow;
      varying vec3 vLamp;
      void main() {
        vec4 mv = modelViewMatrix * vec4( position, 1.0 );
        float depth = max( -mv.z, 1.0 );
        float size = farPixels * 1.8 / depth;
        float beacon = step( 2.5, tone );
        float nearFade = max( beacon, smoothstep( farFocus.z * 0.92, farFocus.z * 1.08, distance( position.xz, farFocus.xy ) ) );
        float reach = farAerial.x * mix( 1.6, 3.2, beacon );
        // Aviation lights blink slowly, about 20 times a minute (on 0.9 s, dark 2.1 s), in step across a 2 km district (an
        // obstruction-light system flashes in sync), each district on its own beat; the lights up one mast share theirs.
        float phase = fract( sin( dot( floor( position.xz / 2000.0 ), vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
        float beat = fract( farAerial.w / 3.0 + phase );
        float flash = mix( 1.0, smoothstep( 0.0, 0.05, beat ) * ( 1.0 - smoothstep( 0.25, 0.32, beat ) ), beacon );
        vGlow = farAerial.y * nearFade * flash * exp( - depth / reach ) * min( 1.0, size * size / 2.25 + beacon );
        vLamp = tone < 0.5 ? vec3( 1.0, 0.52, 0.16 ) : tone < 1.5 ? vec3( 1.0, 0.78, 0.5 ) : tone < 2.5 ? vec3( 0.95, 0.88, 0.74 )
          : vec3( 1.0, 0.06, 0.03 );
        gl_PointSize = clamp( size * mix( 1.0, 1.6, beacon ), mix( 1.25, 2.2, beacon ), mix( 4.0, 4.5, beacon ) );
        gl_Position = vGlow < 0.004 ? vec4( 0.0, 0.0, 2.0, 1.0 ) : projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      varying float vGlow;
      varying vec3 vLamp;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float a = exp( - dot( p, p ) * 3.2 );
        gl_FragColor = vec4( vLamp * ( 1.0 - exp( - a * vGlow * 2.4 ) ), 1.0 );
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  });

  let content = { masses: [], lights: null, beacons: null, terrain: null };
  let settings = tiers[tier] ?? tiers.HIGH, tierName = tier;
  let batches = [], land = null, sea = null, lights = null;
  let nearTiles = null;

  function disposeMesh(mesh) {
    if (!mesh) return;
    mesh.removeFromParent();
    mesh.geometry.dispose();
    mesh.dispose?.();
  }

  function buildBatch({ key, kind, masses }) {
    const mesh = new THREE.InstancedMesh(geometries[kind].clone(), facades ? massMaterial : plainMaterial, masses.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const color = new THREE.Color();
    const groups = new Float32Array(masses.length);
    const packed = facades ? new Float32Array(masses.length * STRIDE) : null;
    masses.forEach((mass, i) => {
      const h = Math.max(0.05, mass.y1 - mass.y0);
      p.set(mass.x, kind === 'gable' ? mass.y0 : mass.y0 + h / 2, mass.z);
      q.setFromAxisAngle(up, mass.yaw ?? 0);
      s.set(mass.width, h, mass.depth);
      mesh.setMatrixAt(i, m.compose(p, q, s));
      mesh.setColorAt(i, color.set(mass.color ?? '#cfc8ba'));
      groups[i] = mass.type === 'trees' ? -1 : mass.group !== 'city' ? 0 : mass.tile == null ? 1 : nearTiles?.has(mass.tile) ? 2 : 0;
      if (packed) packFacade(packed, i * STRIDE, mass.facade ?? null);
    });
    const groupAttribute = new THREE.InstancedBufferAttribute(groups, 1);
    mesh.geometry.setAttribute('farGroup', groupAttribute);
    if (masses.some(m => m.group === 'city' && m.tile != null)) {
      mesh.userData.farTiles = { tiles: masses.map(m => (m.group === 'city' ? m.tile ?? null : null)), groups, attribute: groupAttribute };
    }
    if (packed) for (const [name, attribute] of facadeAttributes(THREE, packed)) mesh.geometry.setAttribute(name, attribute);
    mesh.name = `Far ${key}`;
    mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
    mesh.castShadow = mesh.receiveShadow = false;
    mesh.computeBoundingSphere();
    mesh.userData.farKey = key;
    root.add(mesh);
    return mesh;
  }

  function buildTerrain() {
    const t = content.terrain;
    if (!t) return;
    const geometry = new THREE.BufferGeometry();
    const positions = t.positions.slice();
    const colors = t.colors.slice();
    if (!settings.sea) {
      // One mesh: the sea is painted into the land at sea level. Under the game's own sea (nearSea) it stays at the
      // terrain's floor: painted at the near water's level it would z-fight with it in stripes at a distance.
      const r = nearSea?.rect;
      for (let i = 0; i < t.water.length; i++) {
        if (!t.water[i]) continue;
        const x = positions[i * 3], z = positions[i * 3 + 2];
        const under = r && x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3];
        if (!under || positions[i * 3 + 1] > seaLevel) positions[i * 3 + 1] = seaLevel;
        colors[i * 3] = 0.03; colors[i * 3 + 1] = 0.085; colors[i * 3 + 2] = 0.11;
      }
    }
    // The sky band's vertices follow the land's (direction in x, z; elevation in farSky; -10 on the land).
    const n = positions.length / 3, rows = SKY_ROWS.length, band = rows * SKY_SEGMENTS;
    const allPositions = new Float32Array((n + band) * 3), allColors = new Float32Array((n + band) * 3);
    allPositions.set(positions); allColors.set(colors);
    const sky = new Float32Array(n + band).fill(-10);
    if (!settings.sea) for (let i = 0; i < t.water.length; i++) if (t.water[i]) sky[i] = -20;
    for (let r = 0; r < rows; r++) {
      for (let k = 0; k < SKY_SEGMENTS; k++) {
        const i = n + r * SKY_SEGMENTS + k, a = (k / SKY_SEGMENTS) * Math.PI * 2;
        allPositions[i * 3] = Math.cos(a); allPositions[i * 3 + 2] = Math.sin(a);
        sky[i] = SKY_ROWS[r];
      }
    }
    const index = new Uint32Array(t.index.length + (rows - 1) * SKY_SEGMENTS * 6);
    index.set(t.index);
    let o = t.index.length;
    for (let r = 0; r < rows - 1; r++) {
      for (let k = 0; k < SKY_SEGMENTS; k++) {
        const a = n + r * SKY_SEGMENTS + k, b = n + r * SKY_SEGMENTS + ((k + 1) % SKY_SEGMENTS), c = a + SKY_SEGMENTS, d = b + SKY_SEGMENTS;
        // Facing the camera at the centre (counter-clockwise seen from inside).
        index[o++] = a; index[o++] = b; index[o++] = c;
        index[o++] = b; index[o++] = d; index[o++] = c;
      }
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(allPositions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(allColors, 3));
    geometry.setAttribute('farSky', new THREE.BufferAttribute(sky, 1));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    land = new THREE.Mesh(geometry, landMaterial);
    // The band moves with the camera in the vertex shader, so the bounds do not hold; the land fills the view anyway.
    land.frustumCulled = false;
    land.name = 'Far land';
    land.matrixAutoUpdate = land.matrixWorldAutoUpdate = false;
    root.add(land);
    if (settings.sea) {
      const keep = [];
      for (let k = 0; k < t.index.length; k += 3) {
        const a = t.index[k], b = t.index[k + 1], c = t.index[k + 2];
        if (t.water[a] || t.water[b] || t.water[c]) keep.push(a, b, c);
      }
      if (keep.length) {
        const flat = t.positions.slice();
        for (let i = 1; i < flat.length; i += 3) flat[i] = seaLevel;
        const seaGeometry = new THREE.BufferGeometry();
        seaGeometry.setAttribute('position', new THREE.BufferAttribute(flat, 3));
        const normals = new Float32Array(flat.length);
        for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
        seaGeometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
        seaGeometry.setIndex(keep);
        seaGeometry.computeBoundingSphere();
        sea = new THREE.Mesh(seaGeometry, seaMaterial);
        sea.name = 'Far sea';
        // Blending over the near water: drawn after it, and without depth writes, so a faint far sea never hides it.
        if (blend) sea.renderOrder = 2;
        sea.matrixAutoUpdate = sea.matrixWorldAutoUpdate = false;
        root.add(sea);
      }
    }
  }

  function buildLights(kept) {
    const street = content.lights ?? [];
    // Aviation lights: the content's own (landmarks) and those on the tall buildings this tier keeps.
    const beacons = beaconsOf(kept, Array.from(content.beacons ?? []));
    if ((!street.length && !beacons.length) || !settings.lights) return;
    const geometry = new THREE.BufferGeometry();
    const points = new Float32Array(street.length + beacons.length);
    points.set(street); points.set(beacons, street.length);
    geometry.setAttribute('position', new THREE.BufferAttribute(points, 3));
    const tone = new Float32Array(points.length / 3);
    for (let i = 0; i < street.length / 3; i++) tone[i] = lampTone(street[i * 3], street[i * 3 + 2], i);
    tone.fill(LIGHT_TONES.aviation, street.length / 3);
    geometry.setAttribute('tone', new THREE.BufferAttribute(tone, 1));
    geometry.computeBoundingSphere();
    lights = new THREE.Points(geometry, lightMaterial);
    lights.name = 'Far lights';
    lights.matrixAutoUpdate = lights.matrixWorldAutoUpdate = false;
    lights.frustumCulled = false;
    lights.visible = false;
    root.add(lights);
  }

  function rebuild() {
    for (const mesh of batches) disposeMesh(mesh);
    disposeMesh(land); disposeMesh(sea);
    if (lights) { lights.removeFromParent(); lights.geometry.dispose(); }
    batches = []; land = sea = lights = null;
    const kept = tierMasses(content.masses, settings, centre);
    const plan = planBatches(kept, settings);
    batches = plan.map(buildBatch);
    buildTerrain();
    buildLights(kept);
    root.updateMatrixWorld(true);
  }

  const api = {
    root,
    uniforms: shared,
    get tier() { return tierName; },
    get settings() { return settings; },
    /**
     * masses (massing.js, forms.js), lights [x, y, z, ...] street lights, beacons [x, y, z, ...] aviation lights (besides
     * those on masses flagged `beacon`), terrain (terrain.js shadeRing). Rebuilds the current tier.
     */
    setContent(next) {
      content = { masses: next.masses ?? [], lights: next.lights ?? null, beacons: next.beacons ?? null, terrain: next.terrain ?? null };
      rebuild();
    },
    setTier(name) {
      tierName = name;
      settings = tiers[name] ?? settings;
      rebuild();
      return settings;
    },
    /**
     * The near tiles being drawn (a Set of tile keys, or null for none): their city masses are not drawn. Only the batches
     * whose flags change upload (a few kB when the player crosses a tile edge).
     */
    setNearTiles(shown) {
      nearTiles = shown ? new Set(shown) : null;
      let uploads = 0;
      for (const mesh of batches) {
        const t = mesh.userData.farTiles;
        if (!t) continue;
        let changed = false;
        for (let i = 0; i < t.tiles.length; i++) {
          if (t.tiles[i] == null) continue;
          const next = nearTiles?.has(t.tiles[i]) ? 2 : 0;
          if (t.groups[i] !== next) { t.groups[i] = next; changed = true; }
        }
        if (changed) { t.attribute.needsUpdate = true; uploads++; }
      }
      return uploads;
    },
    /**
     * The far sea's light, as the game's water gets it: sunDirection (towards the sun), sunColor, sky (zenith) and horizon
     * colours (linear THREE.Color or hex), sunStrength (1 clear day .. 0 night), deep (the open sea's deep colour),
     * shallow and shallowShare (the shelf's colour and its share in the body colour at the near water's rectangle, fading
     * to the deep colour 1.5 km past it; share 0 by default). Any may be left out.
     */
    setSeaLighting({ sunDirection, sunColor, sunStrength, sky, horizon, deep, shallow, shallowShare } = {}) {
      if (sunStrength !== undefined) seaLook.farSunStrength.value = sunStrength;
      if (sunDirection) seaLook.farSunDir.value.copy(sunDirection).normalize();
      if (sunColor !== undefined) seaLook.farSunColor.value.set(sunColor);
      if (sky !== undefined) seaLook.farSeaSky.value.set(sky);
      if (horizon !== undefined) seaLook.farSeaHorizon.value.set(horizon);
      if (deep !== undefined) seaLook.farSeaDeep.value.set(deep);
      if (shallow !== undefined) seaLook.farSeaShallow.value.set(shallow);
      if (shallowShare !== undefined) seaLook.farSeaShallowShare.value = shallowShare;
    },
    /** City masses without a tile whose centre is within `radius` of (x, z) are not drawn; near lights fade there. */
    setFocus(x, z, radius) { shared.farFocus.value.set(x, z, radius); },
    /**
     * Per frame. fog: scene.fog (its colour is the haze colour; far / clearFar scales the haze with the weather),
     * dark: 0 day .. 1 night (street lights), camera + renderer size the light sprites, time (s) flashes the aviation
     * lights, sky: the sky's colour (scene.background; the horizon band fades up into it; without it there is no band).
     * skyDome: a sky dome (extensions/sky) draws the sky above the horizon from the haze colour up; the band then only
     * fills below the horizon, so the dome's sun, moon and clouds show down to it.
     */
    update({ camera = null, height = 1080, fog = null, clearFar = null, dark = 0, time = 0, sky = null, skyDome = false } = {}) {
      const weather = fog && clearFar ? Math.min(1, Math.max(0.02, fog.far / clearFar)) : 1;
      shared.farAerial.value.set(settings.aerial * weather, dark, settings.thin ?? 0, time % 3600);
      if (sky?.isColor) {
        shared.farSkyColor.value.copy(sky);
        shared.farSkyBand.value.x = 0.94 * Math.min(camera?.far ?? Infinity, settings.far);
        // At night the city's glow hugs the horizon (the low air it lights is thin), over a dark sky: the band reaches the
        // sky colour at half the height, or the glow fills the lower sky as a murky brown. With a sky dome the band stops at
        // the horizon (the dome draws the gradient: skyBandTop(dark) gives it the same height).
        shared.farSkyBand.value.y = skyDome ? 0 : skyBandTop(dark);
      } else shared.farSkyBand.value.x = 0;
      if (lights) lights.visible = dark > 0.02 && settings.lights;
      if (camera) lightMaterial.uniforms.farPixels.value = height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    },
    /** Programs to warm (renderer.compile with these in the scene). */
    get materials() { return [massMaterial, plainMaterial, landMaterial, seaMaterial, lightMaterial]; },
    stats() {
      return {
        tier: tierName, batches: batches.length, instances: batches.reduce((n, b) => n + b.count, 0),
        meshes: batches.length + (land ? 1 : 0) + (sea ? 1 : 0) + (lights ? 1 : 0), lights: lights ? lights.geometry.attributes.position.count : 0,
        beacons: lights ? lights.geometry.attributes.tone.array.filter(t => t === LIGHT_TONES.aviation).length : 0,
        keys: batches.map(b => b.userData.farKey),
      };
    },
    dispose() {
      for (const mesh of batches) disposeMesh(mesh);
      disposeMesh(land); disposeMesh(sea);
      if (lights) lights.geometry.dispose();
      root.removeFromParent();
      for (const g of Object.values(geometries)) g.dispose();
      for (const material of api.materials) material.dispose();
    },
  };
  api.setTier(tier);
  return api;
}
