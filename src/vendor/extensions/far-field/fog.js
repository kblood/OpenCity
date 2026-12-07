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

/** Patches THREE.ShaderChunk.fog_fragment (idempotent). Call before the first render. */
export function installFarFog(THREE) {
  const chunk = THREE.ShaderChunk.fog_fragment;
  if (chunk.includes(FAR_FOG_MARK)) return false;
  const linear = 'float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );';
  if (!chunk.includes(linear)) throw new Error('far-field: unexpected fog_fragment chunk');
  THREE.ShaderChunk.fog_fragment = chunk.replace(linear, `${FAR_FOG_MARK}
		float fogFactor;
		if ( fogNear < 0.0 ) {
			float farWall = floor( fogFar );
			fogFactor = mix( 1.0 - exp( - vFogDepth / - fogNear ), smoothstep( 0.46 * farWall, farWall, vFogDepth ),
				clamp( fract( fogFar ) / 0.499, 0.0, 1.0 ) );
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

/** The fog factor setFarFog's fog gives at distance d (the shader's formula, for tests and CPU-side checks). */
export function farFogFactor(fog, d) {
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  if (fog.near >= 0) return smooth(fog.near, fog.far, d);
  const wall = Math.floor(fog.far), w = Math.min(1, Math.max(0, (fog.far - wall) / 0.499));
  const mist = 1 - Math.exp(-d / -fog.near);
  return mist + (smooth(0.46 * wall, wall, d) - mist) * w;
}
