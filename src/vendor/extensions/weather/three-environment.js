// Sky, fog and light hooks. They take the colours and lights the game already has and return the weather-adjusted version;
// nothing here adds or removes a light, a fog or a program. The colour maths needs only objects with r, g, b (THREE.Color works).
//
// Typical frame, after the game has set its time-of-day sky, fog and light intensities:
//   env.tintSky(scene.background, skyBase, daylight);   env.tintFog(scene.fog.color, scene.background, daylight);
//   env.fogRange(scene.fog, baseNear, baseFar);          env.flashLight(sun, sunBase, 3);  env.flashLight(hemi, hemiBase, 1.2);

const GREY_DAY = [0.4, 0.44, 0.5];     // linear-ish scene colours; the game's sky is blended towards these
const GREY_NIGHT = [0.012, 0.016, 0.026];
const FOG_DAY = [0.62, 0.66, 0.7];
const FOG_NIGHT = [0.02, 0.025, 0.035];
const clamp01 = x => Math.max(0, Math.min(1, x));
const mix = (a, b, t) => a + (b - a) * t;

function towards(out, rgb, amount) {
  out.r += (rgb[0] - out.r) * amount;
  out.g += (rgb[1] - out.g) * amount;
  out.b += (rgb[2] - out.b) * amount;
  return out;
}

// Rain and storm clouds are darker than a plain overcast; snow light is brighter.
const cloudShade = weather => 1 - 0.7 * clamp01(weather.rainIntensity * 0.55 + weather.stormLevel * 0.25) + 0.12 * weather.snowIntensity;

/** out = the base sky colour dulled by cloud, rain, snow and fog, brightened by the lightning flash. daylight is 0 (night) to 1 (day). */
export function tintSky(out, base, weather, daylight = 1, { strength = 1 } = {}) {
  out.r = base.r; out.g = base.g; out.b = base.b;
  const shade = cloudShade(weather);
  const grey = [mix(GREY_NIGHT[0], GREY_DAY[0] * shade, daylight), mix(GREY_NIGHT[1], GREY_DAY[1] * shade, daylight), mix(GREY_NIGHT[2], GREY_DAY[2] * shade, daylight)];
  const amount = clamp01((weather.cloudCover * 0.55 + weather.rainIntensity * 0.25 + weather.snowIntensity * 0.3 + weather.fogDensity * 0.6) * strength);
  towards(out, grey, Math.min(0.92, amount));
  const flash = weather.lightning;
  if (flash > 0) towards(out, [0.9, 0.93, 1], Math.min(0.7, flash * 0.55));
  return out;
}

/**
 * Fog colour: the tinted sky pulled towards a fog grey as the fog thickens, so the horizon melts into it. Under rain and
 * storm cloud the haze is lit by the same dim sky, so its grey takes the sky's shade: a fog brighter than the storm sky
 * draws far ground and far water as a pale band under a darker sky, with a hard edge where they end.
 */
export function tintFog(out, sky, weather, daylight = 1) {
  out.r = sky.r; out.g = sky.g; out.b = sky.b;
  const shade = cloudShade(weather);
  const fog = FOG_DAY.map((day, i) => mix(FOG_NIGHT[i], day * shade, daylight));
  return towards(out, fog, clamp01(Math.pow(weather.fogDensity, 0.7) * 0.8));
}

/** Weather-adjusted linear fog range: near and far shrink as the fog and haze thicken. Writes near/far (or density on FogExp2). */
export function fogRange(fog, weather, near, far) {
  const f = weather.fogDensity;
  const nearScale = 1 - 0.97 * Math.sqrt(f);
  const farScale = 1 - 0.84 * Math.pow(f, 0.7);
  if ('density' in fog && !('near' in fog)) fog.density = (fog.baseDensity ?? fog.density) * (1 + 6 * f);
  else { fog.near = near * nearScale; fog.far = Math.max(fog.near + 1, far * farScale); }
  return fog;
}

export function createWeatherEnvironment({ THREE = null, weather, strength = 1 } = {}) {
  if (!weather) throw new TypeError('Weather environment needs a weather system');
  void THREE;
  return {
    tintSky: (out, base, daylight = 1) => tintSky(out, base, weather, daylight, { strength }),
    tintFog: (out, sky, daylight = 1) => tintFog(out, sky, weather, daylight),
    fogRange: (fog, near, far) => fogRange(fog, weather, near, far),
    /** Multiplier for the sun: clouds and rain take most of it. */
    get sunScale() { return weather.sunlight; },
    /** Multiplier for skylight and ambient: overcast skies are dim but not as dim as the sun. */
    get skyScale() { return 1 - 0.3 * weather.cloudCover - 0.1 * weather.rainIntensity; },
    /** 0..1 lightning flash right now. */
    get flash() { return weather.lightning; },
    /**
     * Flash an existing light: sets intensity = base + flash * gain. Pass the intensity the game has just computed for this
     * frame as `base` (so the flash never accumulates). No light is added or removed, so no program relinks.
     */
    flashLight(light, base, gain) {
      light.intensity = base + weather.lightning * gain;
      return light;
    },
  };
}
