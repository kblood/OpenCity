// The sky dome: one sphere round the camera, drawn at the far plane after the opaque scene (depth test, no depth write),
// so only the pixels where nothing else is shade it. A gradient from the horizon (the haze colour, so the far field's
// aerial perspective melts into it) through the sky colour to a deeper zenith, a ground colour under the horizon, a sun
// disc with its glow, a moon, stars at night and one cloud layer whose coverage follows the weather's cloudCover.
// Every feature is a define: a tier that drops one relinks the dome's program only. MINIMAL draws the gradient alone.
//
//   const dome = createSkyDome({ THREE, tier: 'HIGH' });
//   scene.add(dome.mesh);
//   dome.update({ sunDirection, moonDirection, sunColor, zenith, sky, horizon, ground, cloudCover, night, time });
import { skyFeatures } from './core.js';

// The horizon gradient is the far-field kit's sky band (far-field runtime.js): (1 - exp(-9 e)) / (1 - exp(-9 * 0.42)) from
// the haze colour at the horizon to the sky colour 0.42 rad (24 degrees) up. Above that the sky deepens to the zenith.
export const SKY_BAND_TOP = 0.42;
export const SKY_BAND_SHARPNESS = 9;

export const SKY_VERTEX = /* glsl */`
varying vec3 vSkyDir;
void main() {
  vSkyDir = position;
  // Centred on the camera (rotation only) and pinned to the far plane: z = w.
  vec4 clip = projectionMatrix * vec4( mat3( viewMatrix ) * position, 1.0 );
  gl_Position = clip.xyww;
}`;

export const SKY_FRAGMENT = /* glsl */`
uniform vec3 skyZenith;
uniform vec3 skyColour;
uniform vec3 skyHorizon;
uniform vec3 skyGround;
uniform vec3 skySunDir;
uniform vec3 skySunColour;
uniform vec3 skyMoonDir;
uniform vec3 skyCloudLit;
uniform vec3 skyCloudShade;
// x cloud cover 0..1, y night 0..1, z time (s), w sun visible 0..1 (its strength after the weather)
uniform vec4 skyState;
// x sun disc radiance, y glow, z sun disc angular radius (cos), w moon angular radius (cos)
uniform vec4 skyDisc;
uniform vec2 skyWind;
uniform float skyBandTop;
varying vec3 vSkyDir;

float skyHash( vec3 p ) { p = fract( p * 0.3183099 + 0.1 ); p *= 17.0; return fract( p.x * p.y * p.z * ( p.x + p.y + p.z ) ); }
float skyHash2( vec2 p ) { p = fract( p * vec2( 0.1031, 0.1030 ) ); p += dot( p, p.yx + 33.33 ); return fract( ( p.x + p.y ) * p.x ); }
float skyNoise( vec2 p ) {
  vec2 i = floor( p ), f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( skyHash2( i ), skyHash2( i + vec2( 1, 0 ) ), f.x ), mix( skyHash2( i + vec2( 0, 1 ) ), skyHash2( i + vec2( 1, 1 ) ), f.x ), f.y );
}
#if SKY_CLOUDS > 0
float skyFbm( vec2 p ) {
  float s = 0.0, a = 0.5;
  for ( int i = 0; i < SKY_CLOUDS; i++ ) { s += a * skyNoise( p ); p = p * 2.03 + vec2( 17.1, 9.7 ); a *= 0.5; }
  return s / ( 1.0 - pow( 0.5, float( SKY_CLOUDS ) ) );
}
#endif

void main() {
  vec3 d = normalize( vSkyDir );
  float e = asin( clamp( d.y, -1.0, 1.0 ) );
  // Gradient: haze at the horizon, the sky colour at the band top, the zenith overhead; the ground below the horizon.
  float band = clamp( ( 1.0 - exp( - max( e, 0.0 ) * ${SKY_BAND_SHARPNESS.toFixed(1)} ) ) / ( 1.0 - exp( - skyBandTop * ${SKY_BAND_SHARPNESS.toFixed(1)} ) ), 0.0, 1.0 );
  vec3 colour = mix( skyHorizon, skyColour, band );
  colour = mix( colour, skyZenith, smoothstep( skyBandTop, 1.45, e ) );
  colour = mix( colour, skyGround, smoothstep( 0.0, -0.12, e ) );
  float cover = skyState.x, night = skyState.y, sunVisible = skyState.w;
  float above = smoothstep( -0.02, 0.06, e );
  float cosSun = dot( d, skySunDir );
#ifdef SKY_SUN
  // Scattering round the sun (forward Mie): warm by the horizon, fading as cloud and haze hide the disc.
  float glow = pow( max( cosSun, 0.0 ), 6.0 ) * 0.22 + pow( max( cosSun, 0.0 ), 48.0 ) * 0.5;
  colour += skySunColour * glow * skyDisc.y * ( 1.0 - 0.6 * cover ) * smoothstep( -0.12, 0.05, skySunDir.y );
#endif
  float clear = 1.0;
#if SKY_CLOUDS > 0
  {
    // One layer at a fixed height: the ray meets it at d.xz / d.y (flattened towards the horizon so it never runs away).
    vec2 uv = d.xz / ( d.y + 0.12 ) * 3.0 + skyWind * skyState.z;
    float n = skyFbm( uv );
    // cloudCover 0: a few wisps; 1: a closed deck. The density ramps over a band so the edges stay soft.
    float threshold = mix( 0.70, 0.22, cover );
    float density = smoothstep( threshold, threshold + 0.22, n ) * above;
    density *= 1.0 - smoothstep( 0.0, 0.06, -e );
    // Lit from the sun's side, a silver edge towards it, darker cores where it is thick; haze takes it at the horizon.
    float lit = 0.55 + 0.45 * clamp( 0.5 + 0.5 * cosSun, 0.0, 1.0 );
    float thick = smoothstep( threshold, threshold + 0.5, n );
    vec3 cloud = mix( skyCloudLit * lit, skyCloudShade, thick * ( 0.4 + 0.5 * cover ) );
    cloud += skySunColour * sunVisible * pow( max( cosSun, 0.0 ), 12.0 ) * 0.6 * ( 1.0 - thick );
    cloud = mix( cloud, skyHorizon, 1.0 - smoothstep( 0.0, 0.25, e ) );
    colour = mix( colour, cloud, density );
    clear = 1.0 - density;
  }
#else
  clear = 1.0 - cover;
#endif
#ifdef SKY_STARS
  if ( night > 0.01 ) {
    // A star in a few per cent of the cells of a 3D grid on the unit sphere, about a pixel across at any resolution.
    vec3 p = d * 180.0;
    vec3 cell = floor( p );
    float h = skyHash( cell );
    vec3 at = vec3( skyHash( cell + 3.1 ), skyHash( cell + 7.7 ), skyHash( cell + 11.3 ) ) * 0.7 + 0.15;
    float px = max( length( fwidth( p ) ), 1e-3 );
    float star = step( 0.982, h ) * ( 1.0 - smoothstep( 0.35 * px, 1.1 * px, length( fract( p ) - at ) ) );
    float mag = pow( fract( h * 31.7 ), 3.0 );
    vec3 tint = mix( vec3( 0.75, 0.82, 1.0 ), vec3( 1.0, 0.88, 0.72 ), fract( h * 13.1 ) );
    colour += tint * star * ( 0.25 + 1.6 * mag ) * night * clear * smoothstep( 0.03, 0.3, e );
  }
#endif
#ifdef SKY_MOON
  {
    float cosMoon = dot( d, skyMoonDir );
    float disc = smoothstep( skyDisc.w - 0.000004, skyDisc.w + 0.000004, cosMoon );
    // Maria: a little low-frequency shade across the disc.
    vec3 side = normalize( cross( skyMoonDir, vec3( 0.0, 1.0, 0.0 ) ) + 1e-4 );
    vec2 m = vec2( dot( d, side ), dot( d, cross( side, skyMoonDir ) ) ) * 900.0;
    float maria = 0.78 + 0.22 * skyNoise( m * 0.18 );
    float moonUp = smoothstep( -0.02, 0.04, skyMoonDir.y );
    colour += vec3( 0.92, 0.94, 1.0 ) * disc * maria * mix( 0.35, 2.2, night ) * mix( 1.0, clear, 0.85 ) * moonUp * above;
    colour += vec3( 0.45, 0.52, 0.7 ) * pow( max( cosMoon, 0.0 ), 400.0 ) * 0.25 * night * clear * moonUp;
  }
#endif
#ifdef SKY_SUN
  {
    // The disc: limb-darkened, behind the clouds; HDR so tone mapping clips it to white.
    float disc = smoothstep( skyDisc.z - 0.000006, skyDisc.z + 0.000006, cosSun );
    float limb = 0.6 + 0.4 * sqrt( clamp( ( cosSun - skyDisc.z ) / ( 1.0 - skyDisc.z ), 0.0, 1.0 ) );
    colour += skySunColour * disc * limb * skyDisc.x * sunVisible * clear * above;
  }
#endif
  gl_FragColor = vec4( colour, 1.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Material defines for a feature set (skyFeatures(tier), or your own { sun, moon, stars, clouds }). */
export function skyDefines(features) {
  const defines = { SKY_CLOUDS: features.clouds | 0 };
  if (features.sun) defines.SKY_SUN = '';
  if (features.moon) defines.SKY_MOON = '';
  if (features.stars) defines.SKY_STARS = '';
  return defines;
}

/**
 * Creates the dome. tier ('HIGH'...'MINIMAL') or features ({ sun, moon, stars, clouds }) picks what it draws;
 * radius only has to sit inside the far plane's frustum (the vertex shader pins it to the far plane anyway).
 * renderOrder defaults high: drawn after the opaque scene so only uncovered pixels shade it.
 */
export function createSkyDome({ THREE, tier = 'HIGH', features = null, radius = 1, segments = 48, renderOrder = 1e6 } = {}) {
  if (!THREE) throw new TypeError('createSkyDome needs THREE');
  const uniforms = {
    skyZenith: { value: new THREE.Color(0.12, 0.25, 0.55) },
    skyColour: { value: new THREE.Color(0.35, 0.55, 0.8) },
    skyHorizon: { value: new THREE.Color(0.7, 0.75, 0.8) },
    skyGround: { value: new THREE.Color(0.25, 0.24, 0.22) },
    skySunDir: { value: new THREE.Vector3(0, 1, 0) },
    skySunColour: { value: new THREE.Color(1, 0.95, 0.85) },
    skyMoonDir: { value: new THREE.Vector3(0, -1, 0) },
    skyCloudLit: { value: new THREE.Color(0.9, 0.9, 0.92) },
    skyCloudShade: { value: new THREE.Color(0.45, 0.47, 0.52) },
    skyState: { value: new THREE.Vector4(0, 0, 0, 1) },
    // Sun: 0.55 degrees across (drawn a little larger than the real 0.53 so it survives at 1080p), moon 0.6.
    skyDisc: { value: new THREE.Vector4(40, 1, Math.cos(0.0048), Math.cos(0.0052)) },
    skyWind: { value: new THREE.Vector2(0.0021, 0.0009) },
    skyBandTop: { value: SKY_BAND_TOP },
  };
  let current = features ?? skyFeatures(tier);
  const material = new THREE.ShaderMaterial({
    name: 'SkyDome', uniforms, vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT, defines: skyDefines(current),
    side: THREE.BackSide, depthWrite: false, depthTest: true, depthFunc: THREE.LessEqualDepth, fog: false, toneMapped: true,
  });
  const geometry = new THREE.SphereGeometry(radius, segments, Math.max(8, segments >> 1));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'Sky dome';
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  mesh.matrixAutoUpdate = false;

  const api = {
    mesh, material, uniforms,
    get features() { return current; },
    /** Change what the dome draws (a tier change): relinks the dome's program only when the defines change. */
    setFeatures(next) {
      const defines = skyDefines(next);
      const same = Object.keys(defines).length === Object.keys(material.defines).length
        && Object.entries(defines).every(([k, v]) => material.defines[k] === v);
      current = next;
      if (same) return false;
      material.defines = defines;
      material.needsUpdate = true;
      return true;
    },
    setTier(name) { return api.setFeatures(skyFeatures(name)); },
    /**
     * Per frame (cheap: uniforms only). Colours are linear THREE.Color-likes; directions point TOWARDS the sun / moon.
     * sunVisible: 0..1 strength of the direct sun after the weather (dims the disc and its glow). cloudLit/cloudShade
     * default from the sky colours. time drifts the clouds (s). bandTop: the elevation (radians) where the horizon haze has
     * become the sky colour (default SKY_BAND_TOP; match the far-field band, e.g. far-field skyBandTop(dark)).
     */
    update({ sunDirection, moonDirection, sunColor, zenith, sky, horizon, ground, cloudCover, night, time, sunVisible,
      cloudLit, cloudShade, sunRadiance, glow, bandTop } = {}) {
      if (sunDirection) uniforms.skySunDir.value.copy(sunDirection).normalize();
      if (moonDirection) uniforms.skyMoonDir.value.copy(moonDirection).normalize();
      else if (sunDirection) uniforms.skyMoonDir.value.copy(uniforms.skySunDir.value).negate();
      if (sunColor) uniforms.skySunColour.value.copy(sunColor);
      if (zenith) uniforms.skyZenith.value.copy(zenith);
      if (sky) uniforms.skyColour.value.copy(sky);
      if (horizon) uniforms.skyHorizon.value.copy(horizon);
      if (ground) uniforms.skyGround.value.copy(ground);
      const s = uniforms.skyState.value;
      if (cloudCover !== undefined) s.x = cloudCover;
      if (night !== undefined) s.y = night;
      if (time !== undefined) s.z = time % 100000;
      if (sunVisible !== undefined) s.w = sunVisible;
      if (sunRadiance !== undefined) uniforms.skyDisc.value.x = sunRadiance;
      if (glow !== undefined) uniforms.skyDisc.value.y = glow;
      if (bandTop !== undefined) uniforms.skyBandTop.value = Math.max(0.02, bandTop);
      if (cloudLit) uniforms.skyCloudLit.value.copy(cloudLit);
      else if (sky && horizon) {
        // Clouds by day: near white lit by the sun and the sky; by night: the horizon's glow on their base.
        const day = 1 - s.y;
        // At night only a little of the city glow: a lot of it turns them brown blobs on a blue sky.
        uniforms.skyCloudLit.value.setRGB(0.92, 0.92, 0.94).multiplyScalar(0.12 + 0.88 * day).lerp(horizon, 0.25 - 0.1 * s.y).lerp(sky, 0.35 * s.y);
        if (sunColor) uniforms.skyCloudLit.value.multiply(uniforms.skySunColour.value.clone().lerp(new THREE.Color(1, 1, 1), 0.6));
      }
      if (cloudShade) uniforms.skyCloudShade.value.copy(cloudShade);
      else if (sky && horizon) uniforms.skyCloudShade.value.copy(horizon).lerp(sky, 0.3 + 0.4 * s.y).multiplyScalar(0.62 + 0.18 * s.x);
      return api;
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
  return api;
}
