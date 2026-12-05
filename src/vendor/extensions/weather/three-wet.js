// Wet-surface material hook: darker albedo, lower roughness, puddles (with a fake sky reflection and ripples on the top tier)
// and snow cover on up-facing surfaces. Takes THREE as a parameter.
//
// The hook patches a material once, with onBeforeCompile, and from then on only changes shared uniforms. A patched material
// never recompiles because the weather changed: the shader always contains the code, and a uniform decides how much of it
// shows (a dry frame costs one uniform branch). So call apply() on a material before its first render, or once during a
// loading prewarm for a material that has already rendered, never while the game is running.
//
// Works with MeshStandardMaterial / MeshPhysicalMaterial (full effect) and MeshLambertMaterial / MeshPhongMaterial
// (darkening and snow). It chains with a material's own onBeforeCompile and keeps its program cache key.

const HEADER_VERTEX = `varying vec3 vWxWorld;`;
const HEADER_FRAGMENT = `
varying vec3 vWxWorld;
uniform float uWxWet;
uniform float uWxPuddle;
uniform float uWxSnow;
uniform vec4 uWxMode;
uniform float uWxTime;
uniform vec3 uWxSky;
float wxHash( vec2 p ) { vec3 q = fract( vec3( p.xyx ) * 0.1031 ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
float wxNoise( vec2 p ) {
  vec2 i = floor( p ); vec2 f = fract( p ); f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( wxHash( i ), wxHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( wxHash( i + vec2( 0.0, 1.0 ) ), wxHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}`;
const VERTEX_WORLD = `
vec4 wxP = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  wxP = batchingMatrix * wxP;
#endif
#ifdef USE_INSTANCING
  wxP = instanceMatrix * wxP;
#endif
vWxWorld = ( modelMatrix * wxP ).xyz;`;
const FRAGMENT_BODY = `
{
  vec3 wxN = inverseTransformDirection( normal, viewMatrix );
  float wxUp = clamp( wxN.y, 0.0, 1.0 );
  float wxFlat = smoothstep( 0.6, 0.95, wxUp );
  float wxWet = clamp( uWxWet * uWxMode.x, 0.0, 1.0 );
  float wxPud = 0.0;
  if ( uWxPuddle * uWxMode.y > 0.001 && wxFlat > 0.01 && wxWet > 0.01 ) {
    float n = wxNoise( vWxWorld.xz * 0.09 ) * 0.62 + wxNoise( vWxWorld.xz * 0.31 + 7.3 ) * 0.38;
    float thr = 0.78 - 0.3 * uWxPuddle;
    wxPud = smoothstep( thr, thr + 0.07, n ) * wxFlat * wxWet;
  }
  float wxDark = mix( 0.34 * wxWet, 0.55 * max( wxWet, uWxPuddle * uWxMode.y ), wxPud );
  diffuseColor.rgb *= 1.0 - wxDark;
  #ifdef STANDARD
    roughnessFactor = mix( roughnessFactor, mix( roughnessFactor * 0.45, 0.06, wxPud ), wxWet );
  #endif
  float wxSnowMask = 0.0;
  if ( uWxSnow > 0.001 && wxUp > 0.35 ) {
    float sn = wxNoise( vWxWorld.xz * 0.8 ) * 0.5 + wxNoise( vWxWorld.xz * 2.3 + 3.1 ) * 0.5;
    wxSnowMask = smoothstep( 0.05, 0.3, uWxSnow * 1.2 - ( 1.0 - sn ) * 0.6 ) * smoothstep( 0.35, 0.8, wxUp );
    diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.8, 0.83, 0.88 ), wxSnowMask );
    #ifdef STANDARD
      roughnessFactor = mix( roughnessFactor, 0.9, wxSnowMask );
    #endif
  }
  #ifdef STANDARD
    if ( wxPud > 0.01 && uWxMode.w > 0.01 ) {
      float fres = pow( 1.0 - clamp( dot( normalize( vViewPosition ), normal ), 0.0, 1.0 ), 3.0 );
      float shine = wxPud * ( 1.0 - wxSnowMask ) * uWxMode.w;
      totalEmissiveRadiance += uWxSky * ( 0.12 + 0.55 * fres ) * shine;
      if ( uWxMode.z > 0.5 ) {
        vec2 q = vWxWorld.xz * 3.0;
        vec2 cell = floor( q );
        float h = wxHash( cell );
        float age = fract( uWxTime * 0.9 + h * 7.0 );
        float r = length( fract( q ) - 0.5 );
        float ring = step( 0.55, h ) * smoothstep( 0.05, 0.0, abs( r - age * 0.5 ) ) * ( 1.0 - age );
        totalEmissiveRadiance += uWxSky * ring * 0.9 * shine;
      }
    }
  #endif
}`;

const CACHE_TAG = '|weather-wet-2';

export function createWetSurfaces({ THREE, weather = null } = {}) {
  if (!THREE?.Color || !THREE?.Vector4) throw new TypeError('Wet surfaces need THREE');
  const uniforms = {
    uWxWet: { value: 0 }, uWxPuddle: { value: 0 }, uWxSnow: { value: 0 },
    uWxMode: { value: new THREE.Vector4(0, 0, 0, 0) }, uWxTime: { value: 0 }, uWxSky: { value: new THREE.Color('#8794a3') },
  };
  const applied = new WeakSet();
  let count = 0, clock = 0;

  function patch(shader) {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${HEADER_VERTEX}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERTEX_WORLD}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${HEADER_FRAGMENT}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${FRAGMENT_BODY}`);
  }

  const api = {
    uniforms,
    get patched() { return count; },
    /**
     * Patch a material (once). Returns it. Pass recompile: true for a material that has already rendered: it then relinks once,
     * so do that while loading.
     */
    apply(material, { recompile = false } = {}) {
      if (!material || material.isMeshBasicMaterial || material.isShaderMaterial || material.isPointsMaterial || material.isLineBasicMaterial) return material;
      if (applied.has(material)) return material;
      applied.add(material);
      count++;
      const baseKey = material.customProgramCacheKey();
      const previous = material.onBeforeCompile;
      material.onBeforeCompile = function (shader, renderer) {
        previous?.call(this, shader, renderer);
        patch(shader);
      };
      material.customProgramCacheKey = () => baseKey + CACHE_TAG;
      if (recompile) material.needsUpdate = true;
      return material;
    },
    /** Patch every material under a root whose name or userData allows it (filter(material, mesh) -> boolean). */
    applyTo(root, filter = () => true, options) {
      const seen = new Set();
      root.traverse(object => {
        for (const material of [].concat(object.material ?? [])) {
          if (!seen.has(material) && filter(material, object)) { seen.add(material); api.apply(material, options); }
        }
      });
      return seen.size;
    },
    /** Colour the puddles reflect: pass the (already tinted) sky or fog colour. */
    setSky(color) { uniforms.uWxSky.value.copy(color); },
    /** The tier follows weather.budget on the next update(); nothing to recompile. */
    setQuality() {},
    /** Write the uniforms. Call once per frame (cheap: six values). */
    update(dt = 0) {
      if (!weather) return;
      const budget = weather.budget;
      clock = (clock + dt) % 1000;
      const level = budget.surface;
      uniforms.uWxWet.value = weather.wetness;
      uniforms.uWxPuddle.value = budget.puddles ? weather.puddles : 0;
      uniforms.uWxSnow.value = level > 0 ? weather.snowCover : 0;
      uniforms.uWxMode.value.set(level > 0 ? 1 : 0, budget.puddles ? 1 : 0, budget.ripples ? 1 : 0, budget.reflection);
      uniforms.uWxTime.value = clock;
    },
    /** True while any effect is visible: a host can skip work or lower its idle render rate when this is false. */
    get active() { return uniforms.uWxWet.value > 0.002 || uniforms.uWxSnow.value > 0.002; },
    dispose() {},
  };
  return api;
}
