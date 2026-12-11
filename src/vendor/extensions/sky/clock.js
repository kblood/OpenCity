// Sky kit clock: engine-free time-of-day maths. The game's day clock, the sun and moon directions and the day/night factors
// that drive the sky, the lights, the street lamps and the crowd. No THREE, no DOM.
//
// Lifted from OpenCity's src/game/time-weather.js (C13 / LOOK-1) so every client (three.js, the Unity port in
// unity/Packages/com.gamesystems.weather) uses the same numbers; the formulas, the operation order and the constants are kept
// exactly (a Unity golden test compares them to 1e-12). Directions are in the right-handed three.js frame: +y up, the sun
// rises along +x at 06:00 and sets along -x at 18:00, tilted towards -z.
//
//   createDayClock({ hour, daySeconds })   the city clock: tick(dt) advances it and returns the weather step for that frame
//   sunDirection(hour) / moonDirection     unit vectors [x, y, z]; the moon is opposite the sun
//   dayFactors(sunY)                       daylight, twilight, dark and the sun colour mix from the sun's height
//   lampsOn(hour, weather), streetDensity  when the street lights come on, how busy the pavements are
//   baseSkyColour, sunColour, groundColour linear RGB before the weather tint (the colours of the browser build)

const TAU = Math.PI * 2;

export const DAY_CLOCK = Object.freeze({
  hour: 12,             // start of the day when nothing else is asked for
  daySeconds: 1440,     // real seconds per game day (24 minutes)
  maxWeatherStep: 30,   // a long stall (a hidden tab) steps the weather by at most this much
  sunTilt: -0.39,       // z of the sun path before normalising: the sun stands to the south (-z)
});

/** Hour of day wrapped into [0, 24). */
export const wrapHour = hour => ((hour % 24) + 24) % 24;

/** three.js MathUtils.smoothstep(x, min, max). */
export function smoothstep(x, min, max) {
  if (x <= min) return 0;
  if (x >= max) return 1;
  x = (x - min) / (max - min);
  return x * x * (3 - 2 * x);
}

/** The sun's angle on its circle, radians: 0 at 06:00, pi/2 at noon. */
export const sunAngle = hour => (hour - 6) / 24 * TAU;
/** Sine of the sun's angle (before the tilt is applied): 1 at noon, -1 at midnight. Lamps and the crowd key on it. */
export const sunElevation = hour => Math.sin(sunAngle(hour));

/** Unit vector towards the sun, [x, y, z]. Normalised the way THREE.Vector3.normalize does (multiply by 1 / length). */
export function sunDirection(hour, tilt = DAY_CLOCK.sunTilt) {
  const angle = sunAngle(hour);
  const x = Math.cos(angle), y = Math.sin(angle), z = tilt;
  const inv = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
  return [x * inv, y * inv, z * inv];
}

/** Unit vector towards the moon: opposite the sun. */
export function moonDirection(hour, tilt = DAY_CLOCK.sunTilt) {
  const [x, y, z] = sunDirection(hour, tilt);
  return [-x, -y, -z];
}

/**
 * The day/night factors from the sun's height (sunDirection(hour)[1]):
 *   daylight  0 (night) .. 1 (day); the sky kit's skyLighting uses the same ramp
 *   twilight  1 with the sun near the horizon, 0 well above or below it
 *   dark      0 by day .. 1 at night: windows, lamps and car lights glow with it
 *   sunMix    how far the sun colour has gone from the low warm one to the high white one
 */
export function dayFactors(sunY) {
  return {
    daylight: smoothstep(sunY, -0.18, 0.24),
    twilight: 1 - smoothstep(Math.abs(sunY), 0.04, 0.42),
    dark: 1 - smoothstep(sunY, -0.10, 0.18),
    sunMix: smoothstep(sunY, 0, 0.55),
  };
}

/** 0..1 how much night sky (stars, moon glow) shows; fog hides it. */
export const skyNight = (sunY, fog = 0) => (1 - smoothstep(sunY, -0.16, 0.02)) * (1 - 0.9 * fog);
/** 0..1 how visible the sun disc is: above the horizon and let through by the weather (weather.sunlight). */
export const sunVisible = (sunY, sunlight = 1) => smoothstep(sunY, -0.03, 0.06) * sunlight;

/** Street lights are on at night and in rain, snow, thick fog or a storm. weather: { rain, snow, fog, storm } (0..1). */
export function lampsOn(hour, { rain = 0, snow = 0, fog = 0, storm = 0 } = {}) {
  return sunElevation(hour) < 0.16 || rain > 0.15 || snow > 0.15 || fog > 0.55 || storm > 0.3;
}

/** Pavement density multiplier: fewer people at night, up to a third fewer in bad weather (weather.shelterUrgency()). */
export function streetDensity(hour, shelterUrgency = 0) {
  const day = 0.62 + 0.38 * smoothstep(sunElevation(hour), -0.55, 0.52);
  return day * (1 - 0.34 * shelterUrgency);
}

/** "HH:MM", minutes floored. */
export function clockLabel(hour) {
  const minutes = Math.floor(hour * 60);
  return [Math.floor(minutes / 60), minutes % 60].map(value => String(value).padStart(2, '0')).join(':');
}

// Colours, as sRGB hex, decoded to linear exactly as THREE.Color does with colour management on (three r152+).
export const SKY_COLOURS = Object.freeze(['#14213e', '#e59771', '#a8c9df', '#687481']);   // night, twilight, day, (unused grey)
export const SUN_COLOURS = Object.freeze(['#ffd4a1', '#fff0d6']);                         // low sun, high sun
export const GROUND_ALBEDO = Object.freeze([0.105, 0.1, 0.092]);                          // linear
export const GROUND_NIGHT = Object.freeze([0.012, 0.010, 0.008]);                         // linear, the street lights' spill

/** THREE.SRGBToLinear. */
export const srgbToLinear = c => (c < 0.04045 ? c * 0.0773993808 : Math.pow(c * 0.9478672986 + 0.0521327014, 2.4));
/** '#rrggbb' to linear [r, g, b]. */
export function hexToLinear(hex) {
  const n = Math.floor(parseInt(String(hex).replace('#', ''), 16));
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255].map(srgbToLinear);
}
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** The clear sky colour (linear) before the weather tints it: night, through the twilight glow, to the day blue. */
export function baseSkyColour(sunY) {
  const { daylight, twilight } = dayFactors(sunY);
  const [night, dusk, day] = SKY_COLOURS.map(hexToLinear);
  return lerp3(lerp3(night, dusk, twilight * daylight), day, daylight * (1 - twilight));
}

/** The sun's colour (linear): warm when low, near white when high. */
export function sunColour(sunY) {
  const [low, high] = SUN_COLOURS.map(hexToLinear);
  return lerp3(low, high, dayFactors(sunY).sunMix);
}

/**
 * The street's radiance as reflections and the dome below the horizon see it (linear): lit by the sun and the sky by day,
 * by the street lights' spill at night. lit: skyLighting() of this frame; envIrradiance as passed to it (0: no env map).
 */
export function groundColour(sunIntensity, sunY, lit, envIrradiance = 0) {
  const fill = (sunIntensity * Math.max(0, sunY) + lit.sky + lit.environment * envIrradiance * Math.PI) / Math.PI;
  return [GROUND_ALBEDO[0] * fill + GROUND_NIGHT[0], GROUND_ALBEDO[1] * fill + GROUND_NIGHT[1], GROUND_ALBEDO[2] * fill + GROUND_NIGHT[2]];
}

/**
 * The city clock. hour: start hour; daySeconds: real seconds per game day. tick(dt) advances the hour by dt seconds and
 * returns the weather step for the frame (dt capped at maxWeatherStep): call weather.setTimeOfDay(clock.hour) then
 * weather.step(returned value).
 */
export function createDayClock({ hour = DAY_CLOCK.hour, daySeconds = DAY_CLOCK.daySeconds, maxWeatherStep = DAY_CLOCK.maxWeatherStep } = {}) {
  let now = Number.isFinite(hour) ? wrapHour(hour) : DAY_CLOCK.hour;
  let length = daySeconds > 0 && Number.isFinite(daySeconds) ? daySeconds : DAY_CLOCK.daySeconds;
  return {
    get hour() { return now; },
    get daySeconds() { return length; },
    setHour(value) { if (Number.isFinite(value)) now = wrapHour(value); },
    setDaySeconds(value) { if (Number.isFinite(value) && value > 0) length = value; },
    tick(dt) {
      const step = Math.max(0, dt);
      now = wrapHour(now + 24 * step / length);
      return Math.min(step, maxWeatherStep);
    },
  };
}
