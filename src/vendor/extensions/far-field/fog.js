// Scene fog that matches the far field's aerial perspective. The far field hazes with 1 - exp(-d / L); three's linear fog
// is smoothstep(near, far, d), which is opaque at `far`. Near content that reaches past half the haze length (the
// playable ground plane, the near sea) would end in a pale band where it meets the far field's land, which is still
// clear there. installFarFog patches three's fog chunk once, before any program compiles; setFarFog then writes the
// far-field mode into a THREE.Fog:
//
//   fog.near = -L                    (negative: far-field mode; L = haze length)
//   fog.far  = floor(wall) + 0.499 w (w 0..1: the share of the weather's fog wall, smoothstep(0.46 wall, wall))
//
// A fog with near >= 0 is the plain linear fog, so other code that sets near and far (an underwater fog, a game with
// the far field off) is unaffected.

export const FAR_FOG_MARK = '/* far-field fog */';

/**
 * The haze model both fogs share (GLSL). farHaze(colour, haze, tau): light through optical depth tau (distance / haze
 * length) loses its colour towards the haze per channel (blue first, red last: 1 - exp(-tau * (0.82, 1, 1.22))) and
 * drains its saturation, so a far block turns paler and cooler before it vanishes, as through real air, instead of
 * fading evenly into a flat wall. farThinning(camera y, point y, H): the mean density along the ray, relative to ground
 * level, of a haze that thins with height on scale H (an exponential atmosphere; 1 when H = 0): a tower's top stands
 * out of the haze its base sits in, and from a roof the far ground is a little clearer than from the street.
 * farGround(camera y, distance): the extra optical path (metres, divided by the haze length like the distance) of the
 * dust and exhaust a city holds in its lowest few tens of metres. A viewer down in it sees a street's far end turn
 * paler and towards the haze's colour (by day blue-grey, at night the warm glow) within a few hundred metres; the ray
 * leaves the layer after about FAR_GROUND_REACH, so the skyline beyond is only a little hazier for it; from a roof
 * (FAR_GROUND_H, the layer's height scale) it all but goes. It depends on the camera alone, so the near fog and the far
 * field (which both add it) agree where one hands over to the other.
 */
export const FAR_HAZE_GLSL = /* glsl */`
#ifndef FAR_HAZE
#define FAR_HAZE
vec3 farHaze( vec3 c, vec3 haze, float tau ) {
  vec3 m = 1.0 - exp( - tau * vec3( 0.82, 1.0, 1.22 ) );
  float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
  c = mix( c, vec3( l ), min( 1.0, tau * 0.9 ) * 0.6 );
  return mix( c, haze, m );
}
#define FAR_GROUND 1.6
#define FAR_GROUND_H 45.0
#define FAR_GROUND_REACH 600.0
float farGround( float hc, float d ) {
  return FAR_GROUND * min( d, FAR_GROUND_REACH ) * exp( - max( hc, 0.0 ) / FAR_GROUND_H );
}
float farThinning( float hc, float hp, float H ) {
  if ( H <= 0.0 ) return 1.0;
  hc = max( hc, 0.0 ); hp = max( hp, 0.0 );
  float dh = hp - hc;
  if ( abs( dh ) < 1.0 ) return exp( - hc / H );
  return max( 0.0, H * ( exp( - hc / H ) - exp( - hp / H ) ) / dh );
}
#endif
`;

/** The street-level layer's share (farGround), as the shader has it. */
export const FAR_GROUND = Object.freeze({ share: 1.6, height: 45, reach: 600 });

/** farGround on the CPU (the shader's formula): extra optical path in metres. */
export function farGround(hc, d) {
  return FAR_GROUND.share * Math.min(d, FAR_GROUND.reach) * Math.exp(-Math.max(hc, 0) / FAR_GROUND.height);
}

/** farThinning on the CPU (the shader's formula). */
export function farThinning(hc, hp, H) {
  if (H <= 0) return 1;
  hc = Math.max(hc, 0); hp = Math.max(hp, 0);
  const dh = hp - hc;
  if (Math.abs(dh) < 1) return Math.exp(-hc / H);
  return Math.max(0, (H * (Math.exp(-hc / H) - Math.exp(-hp / H))) / dh);
}

/**
 * The haze colour for a sky colour (linear THREE.Color-like {r, g, b}; written into `out`): air near the horizon is
 * paler than the sky overhead by day (light scattered many times turns white), and over a city at night it glows
 * with the street lights it scatters (dark 0 day .. 1 night): the night haze is mixed towards `glow`, a dull warm grey
 * (sodium and LED light scattered by the low air), so the horizon of a lit city reads brown-grey under a dark blue sky
 * and the towers stand against it as silhouettes; it is a mix, not a per-channel max, or the sky's blue survives under
 * the glow's red and the haze turns purple. Returns out.
 */
export function hazeColor(out, sky, { dark = 0, white = 0.34, glow = [0.072, 0.05, 0.03], glowShare = 0.6 } = {}) {
  const day = white * (1 - dark);
  let r = sky.r + (0.85 - sky.r) * day, g = sky.g + (0.85 - sky.g) * day, b = sky.b + (0.85 - sky.b) * day;
  const k = glowShare * dark;
  r += (glow[0] - r) * k; g += (glow[1] - g) * k; b += (glow[2] - b) * k;
  out.r = r; out.g = g; out.b = b;
  return out;
}

/** Patches THREE.ShaderChunk.fog_fragment (idempotent). Call before the first render. */
export function installFarFog(THREE) {
  const chunk = THREE.ShaderChunk.fog_fragment;
  if (chunk.includes(FAR_FOG_MARK)) return false;
  const linear = 'float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );';
  if (!chunk.includes(linear)) throw new Error('far-field: unexpected fog_fragment chunk');
  if (!THREE.ShaderChunk.fog_pars_fragment.includes('#ifdef USE_FOG')) throw new Error('far-field: unexpected fog_pars_fragment chunk');
  THREE.ShaderChunk.fog_pars_fragment = THREE.ShaderChunk.fog_pars_fragment.replace('#ifdef USE_FOG', `#ifdef USE_FOG
${FAR_HAZE_GLSL}`);
  // Far mode: the haze (farHaze) blended towards the plain colour under the weather's linear wall by its weight w, so
  // at w = 1 it is the linear fog exactly (setFarFog switches to it there).
  THREE.ShaderChunk.fog_fragment = chunk.replace(linear, `${FAR_FOG_MARK}
		float fogFactor;
		if ( fogNear < 0.0 ) {
			float farWall = floor( fogFar );
			float farW = clamp( fract( fogFar ) / 0.499, 0.0, 1.0 );
			gl_FragColor.rgb = mix( farHaze( gl_FragColor.rgb, fogColor, ( vFogDepth + farGround( cameraPosition.y, vFogDepth ) ) / - fogNear ), gl_FragColor.rgb, farW );
			fogFactor = smoothstep( 0.46 * farWall, farWall, vFogDepth ) * farW;
		} else {
			fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
		}`);
  return true;
}

/**
 * Writes the far-field fog into a THREE.Fog: haze length `haze` (metres), blended towards a fog wall at `wall` (from
 * 0.46 wall to wall) by `weight` 0..1. At weight 1 it is the plain linear fog (near, far) exactly.
 */
export function setFarFog(fog, { haze, wall, weight = 0, near = 0.46 * wall }) {
  if (weight >= 0.995) { fog.near = near; fog.far = wall; return fog; }
  fog.near = -Math.max(1, haze);
  fog.far = Math.floor(Math.max(1, wall)) + 0.499 * Math.max(0, weight);
  return fog;
}

/**
 * The share of the fog colour setFarFog's fog gives at distance d (green channel, before the desaturation; for tests),
 * seen from camera height cameraY (the street-level layer, farGround; the default leaves it out).
 */
export function farFogFactor(fog, d, cameraY = Infinity) {
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  if (fog.near >= 0) return smooth(fog.near, fog.far, d);
  const wall = Math.floor(fog.far), w = Math.min(1, Math.max(0, (fog.far - wall) / 0.499));
  // The haze's green channel (farHaze's middle extinction), weighted off by w, under the wall's share w.
  const mist = 1 - Math.exp(-(d + farGround(cameraY, d)) / -fog.near);
  return 1 - (1 - smooth(0.46 * wall, wall, d) * w) * (1 - mist * (1 - w));
}
