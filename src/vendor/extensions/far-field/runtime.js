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

/**
 * Per tier: city = macro cell size the playable city's masses are batched by (Infinity: one batch), region = cell size of
 * the region masses (0: none), cityReach / regionReach / houseReach = how far from the city centre masses are kept,
 * minRegionHeight = region masses lower than this are dropped (except houses inside houseReach), gables = draw pitched
 * roofs, lights = night point sprites, sea = separate sea mesh (else the sea is painted into the land mesh), aerial = the
 * clear-day haze length in metres (1 - exp(-d / aerial)), far = camera far plane, mergeBelow = region cells with fewer
 * masses than this share one batch, single = everything in one batch (with the sea painted into the land).
 * Draws at most (before frustum culling): HIGH 18, MEDIUM 14, LOW 8, MINIMAL 3.
 */
export const FAR_TIERS = Object.freeze({
  HIGH: Object.freeze({ city: 768, region: 3072, mergeBelow: 160, cityReach: 4000, regionReach: 9800, houseReach: 4200, minRegionHeight: 0, gables: true, lights: true, sea: true, aerial: 5200, far: 16000, maxDraws: 18 }),
  MEDIUM: Object.freeze({ city: 768, region: 3072, mergeBelow: 280, cityReach: 3000, regionReach: 6500, houseReach: 2800, minRegionHeight: 9, gables: true, lights: true, sea: true, aerial: 3800, far: 12000, maxDraws: 14 }),
  LOW: Object.freeze({ city: Infinity, region: 6144, mergeBelow: 600, cityReach: 2000, regionReach: 3600, houseReach: 1500, minRegionHeight: 14, gables: false, lights: true, sea: true, aerial: 2400, far: 7000, maxDraws: 8 }),
  MINIMAL: Object.freeze({ single: true, city: Infinity, region: 0, cityReach: 1800, regionReach: 3200, houseReach: 0, minRegionHeight: 9, gables: false, lights: true, sea: false, aerial: 1800, far: 5500, maxDraws: 3 }),
});

const AERIAL_FOG = /* glsl */`
#ifdef USE_FOG
  float farMist = 1.0 - exp( - max( vFogDepth, 0.0 ) / farAerial.x );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, farMist );
#endif
`;

const ROOF_VARYINGS = /* glsl */`
varying vec4 vFarRoof;
varying vec3 vFarRoofW;
`;

const SEA_HEAD = /* glsl */`
varying vec3 vFarSeaW;
uniform vec3 farSeaDeep;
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
`;

const HIDE_HEAD = /* glsl */`
attribute float farGroup;
uniform vec3 farFocus;
`;
// City masses the near field draws collapse to a point (outside the clip volume). farGroup: 0 always drawn, 1 hidden
// within farFocus.z of the focus, 2 hidden (its near tile is drawn; setNearTiles).
const HIDE_BODY = /* glsl */`
#ifdef USE_INSTANCING
  if ( farGroup > 1.5 ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
  else if ( farGroup > 0.5 ) {
    vec2 farCentre = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xz;
    if ( distance( farCentre, farFocus.xy ) < farFocus.z ) gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
  }
#endif
`;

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
    const d = Math.hypot(m.x - cx, m.z - cz);
    if (m.group === 'city') { if (d <= settings.cityReach) keep.push(m); continue; }
    if (!settings.region && !settings.single) continue;
    if (d > settings.regionReach) continue;
    const house = m.type === 'house' || m.type === 'roof';
    if (m.type !== 'deck' && (house ? d > settings.houseReach : m.y1 - m.y0 < settings.minRegionHeight)) continue;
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
      const rest = [];
      for (const [key, list] of groupByCell(boxes.filter(m => m.group !== 'city'), settings.region)) {
        if (list.length < (settings.mergeBelow ?? 0)) rest.push(...list);
        else batches.push({ key: `region:${key}`, kind: 'box', masses: list });
      }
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
    farAerial: { value: new THREE.Vector4(5000, 0, 0, 0) },
  };
  // Far facades skip the parallax rooms and the normal fetches (a pixel there is a whole storey) and keep the rest.
  const farTier = { value: new THREE.Vector4(0, 0, 0.8, 0) };
  const hook = (material, key, extra = () => {}) => {
    material.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, shared);
      extra(shader);
      shader.vertexShader = HIDE_HEAD + shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>\n${HIDE_BODY}`);
      shader.fragmentShader = 'uniform vec4 farAerial;\n' + shader.fragmentShader.replace('#include <fog_fragment>', AERIAL_FOG);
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
  vFarRoof = vec4( instanceMatrix[3].xz, ( position.y + 0.5 ) * length( instanceMatrix[1].xyz ), objectNormal.y );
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
    shader.vertexShader = 'varying vec3 vFarW;\n' + shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nvFarW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    shader.fragmentShader = `varying vec3 vFarW;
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
    farSeaDeep: { value: new THREE.Color('#0b3442') }, farSeaSky: { value: new THREE.Color('#6f9fd8') },
    farSeaHorizon: { value: new THREE.Color('#c9dcec') }, farSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.2).normalize() },
    farSunColor: { value: new THREE.Color('#fff4e0') }, farSunStrength: { value: 1 },
  };
  const seaMaterial = hook(new THREE.MeshStandardMaterial({ color: '#1d4a5a', roughness: 0.12, metalness: 0, polygonOffset: true,
    // Behind the near water, or (blending) just in front of it, by more than its waves.
    polygonOffsetFactor: blend ? -2 : 2, polygonOffsetUnits: blend ? -8 : 8, transparent: blend, depthWrite: !blend }), blend ? 'sea-blend' : 'sea', shader => {
    Object.assign(shader.uniforms, seaLook, blend ? { farSeaRect: seaRect, farSeaBand: seaBand } : {});
    shader.vertexShader = 'varying vec3 vFarSeaW;\n' + shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nvFarSeaW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    shader.fragmentShader = SEA_HEAD + (blend ? 'uniform vec4 farSeaRect;\nuniform float farSeaBand;\n' : '') +
      shader.fragmentShader.replace('#include <fog_fragment>', `{
  vec3 farV = normalize( cameraPosition - vFarSeaW );
  float farF = 0.02 + 0.98 * pow( 1.0 - clamp( farV.y, 0.0, 1.0 ), 5.0 );
  vec3 farR = vec3( - farV.x, abs( farV.y ), - farV.z );
  vec3 farSky = mix( farSeaHorizon, farSeaSky, smoothstep( 0.0, 0.55, farR.y ) );
  float farS = max( dot( farR, farSunDir ), 0.0 );
  // Light scattered up out of the water (the water kit's): the sun's share, at night only what the sky gives.
  float farLight = ( 0.55 + 0.45 * max( farSunDir.y, 0.0 ) ) * mix( max( dot( farSeaSky, vec3( 0.2126, 0.7152, 0.0722 ) ) * 1.4, 0.06 ), 1.0,
    clamp( farSunStrength, 0.0, 1.0 ) );
  // Mixed in the output colour space, like the water kit: this runs after the tone mapping and the colour space conversion.
  gl_FragColor.rgb = mix( farSeaOut( farSeaDeep * 0.8 * farLight ),
    farSeaOut( farSky + farSunColor * ( pow( farS, 900.0 ) * 9.0 + pow( farS, 90.0 ) * 0.18 ) ), farF );
}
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

  // Night street lights: point sprites, a few pixels at most, hidden where the real lamps stand.
  const lightMaterial = new THREE.ShaderMaterial({
    uniforms: { ...shared, farPixels: { value: 900 }, farLightColor: { value: new THREE.Color(1, 0.72, 0.42) } },
    vertexShader: /* glsl */`
      uniform vec3 farFocus;
      uniform vec4 farAerial;
      uniform float farPixels;
      attribute float tone;
      varying float vGlow;
      varying float vTone;
      void main() {
        vec4 mv = modelViewMatrix * vec4( position, 1.0 );
        float depth = max( -mv.z, 1.0 );
        float size = farPixels * 1.8 / depth;
        float nearFade = smoothstep( farFocus.z * 0.92, farFocus.z * 1.08, distance( position.xz, farFocus.xy ) );
        vGlow = farAerial.y * nearFade * exp( - depth / ( farAerial.x * 1.6 ) ) * min( 1.0, size * size / 2.25 );
        vTone = tone;
        gl_PointSize = clamp( size, 1.25, 4.0 );
        gl_Position = vGlow < 0.004 ? vec4( 0.0, 0.0, 2.0, 1.0 ) : projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 farLightColor;
      varying float vGlow;
      varying float vTone;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float a = exp( - dot( p, p ) * 3.2 );
        vec3 led = vec3( 0.95, 0.93, 0.86 );
        gl_FragColor = vec4( mix( farLightColor, led, vTone ) * a * vGlow * 2.2, 1.0 );
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  });

  let content = { masses: [], lights: null, terrain: null };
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
      groups[i] = mass.group !== 'city' ? 0 : mass.tile == null ? 1 : nearTiles?.has(mass.tile) ? 2 : 0;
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
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setIndex(new THREE.BufferAttribute(t.index, 1));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    land = new THREE.Mesh(geometry, landMaterial);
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

  function buildLights() {
    const points = content.lights;
    if (!points?.length || !settings.lights) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(points instanceof Float32Array ? points : new Float32Array(points), 3));
    const tone = new Float32Array(points.length / 3);
    for (let i = 0; i < tone.length; i++) tone[i] = ((Math.imul(i, 2654435761) >>> 0) / 4294967296) < 0.35 ? 1 : 0;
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
    const plan = planBatches(tierMasses(content.masses, settings, centre), settings);
    batches = plan.map(buildBatch);
    buildTerrain();
    buildLights();
    root.updateMatrixWorld(true);
  }

  const api = {
    root,
    uniforms: shared,
    get tier() { return tierName; },
    get settings() { return settings; },
    /** masses (massing.js), lights [x, y, z, ...], terrain (terrain.js shadeRing). Rebuilds the current tier. */
    setContent(next) {
      content = { masses: next.masses ?? [], lights: next.lights ?? null, terrain: next.terrain ?? null };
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
     * colours (linear THREE.Color or hex), sunStrength (1 clear day .. 0 night), deep (the open sea's deep colour). Any may be
     * left out.
     */
    setSeaLighting({ sunDirection, sunColor, sunStrength, sky, horizon, deep } = {}) {
      if (sunStrength !== undefined) seaLook.farSunStrength.value = sunStrength;
      if (sunDirection) seaLook.farSunDir.value.copy(sunDirection).normalize();
      if (sunColor !== undefined) seaLook.farSunColor.value.set(sunColor);
      if (sky !== undefined) seaLook.farSeaSky.value.set(sky);
      if (horizon !== undefined) seaLook.farSeaHorizon.value.set(horizon);
      if (deep !== undefined) seaLook.farSeaDeep.value.set(deep);
    },
    /** City masses without a tile whose centre is within `radius` of (x, z) are not drawn; near lights fade there. */
    setFocus(x, z, radius) { shared.farFocus.value.set(x, z, radius); },
    /**
     * Per frame. fog: scene.fog (its colour is the haze colour; far / clearFar scales the haze with the weather),
     * dark: 0 day .. 1 night (street lights), camera + renderer size the light sprites.
     */
    update({ camera = null, height = 1080, fog = null, clearFar = null, dark = 0 } = {}) {
      const weather = fog && clearFar ? Math.min(1, Math.max(0.02, fog.far / clearFar)) : 1;
      shared.farAerial.value.set(settings.aerial * weather, dark, 0, 0);
      if (lights) lights.visible = dark > 0.02 && settings.lights;
      if (camera) lightMaterial.uniforms.farPixels.value = height / (2 * Math.tan((camera.fov * Math.PI) / 360));
    },
    /** Programs to warm (renderer.compile with these in the scene). */
    get materials() { return [massMaterial, plainMaterial, landMaterial, seaMaterial, lightMaterial]; },
    stats() {
      return {
        tier: tierName, batches: batches.length, instances: batches.reduce((n, b) => n + b.count, 0),
        meshes: batches.length + (land ? 1 : 0) + (sea ? 1 : 0) + (lights ? 1 : 0), lights: lights ? lights.geometry.attributes.position.count : 0,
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
