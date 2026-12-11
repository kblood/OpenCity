// Weather presets, climate defaults and per-tier budgets. Pure data: no engine, no allocation after load.
import { SYSTEM_TIERS } from '../host/system.js';

export const WEATHER_KINDS = Object.freeze(['clear', 'cloudy', 'overcast', 'rain', 'storm', 'fog', 'snow']);

// Every preset is a target for the blended channels:
//   cloud 0..1 sky cover · rain, snow 0..1 intensity · fog 0..1 (1 = about 40 m visibility) · wind m/s (mean) ·
//   gust 0..1 gustiness · storm 0..1 lightning activity · tempC offset from the climate temperature ·
//   minC / maxC clamp the final temperature (rain never freezes, snow never thaws while it falls).
export const WEATHER_PRESETS = Object.freeze(Object.fromEntries(Object.entries({
  clear:    { cloud: 0.06, rain: 0,    snow: 0,    fog: 0,    wind: 2.5,  gust: 0.15, storm: 0, tempC: 2,   minC: -60, maxC: 60 },
  cloudy:   { cloud: 0.52, rain: 0,    snow: 0,    fog: 0,    wind: 4,    gust: 0.25, storm: 0, tempC: 0,   minC: -60, maxC: 60 },
  overcast: { cloud: 0.88, rain: 0,    snow: 0,    fog: 0.04, wind: 4.5,  gust: 0.25, storm: 0, tempC: -1,  minC: -60, maxC: 60 },
  rain:     { cloud: 0.92, rain: 0.55, snow: 0,    fog: 0.08, wind: 6,    gust: 0.4,  storm: 0, tempC: -2,  minC: 1.5, maxC: 60 },
  storm:    { cloud: 1,    rain: 1,    snow: 0,    fog: 0.14, wind: 12,   gust: 0.9,  storm: 1, tempC: -3,  minC: 1.5, maxC: 60 },
  fog:      { cloud: 0.55, rain: 0,    snow: 0,    fog: 1,    wind: 1.2,  gust: 0.05, storm: 0, tempC: -2,  minC: -60, maxC: 60 },
  snow:     { cloud: 0.95, rain: 0,    snow: 0.6,  fog: 0.22, wind: 3,    gust: 0.2,  storm: 0, tempC: -16, minC: -60, maxC: -0.5 },
}).map(([name, value]) => [name, Object.freeze(value)])));

export const CHANNELS = Object.freeze(['cloud', 'rain', 'snow', 'fog', 'wind', 'gust', 'storm', 'tempC', 'minC', 'maxC']);

// Seeded schedule: Markov chain over the kinds, dwell time in seconds [min, max] per kind.
export const WEATHER_SCHEDULE = Object.freeze({
  dwell: Object.freeze({
    clear: [300, 900], cloudy: [180, 480], overcast: [180, 420], rain: [150, 420], storm: [90, 240], fog: [150, 360], snow: [240, 600],
  }),
  next: Object.freeze({
    clear:    { cloudy: 0.55, fog: 0.1, overcast: 0.1, rain: 0.05, snow: 0.03 },
    cloudy:   { clear: 0.35, overcast: 0.3, rain: 0.15, fog: 0.08, snow: 0.05 },
    overcast: { cloudy: 0.25, rain: 0.35, fog: 0.15, clear: 0.1, snow: 0.1, storm: 0.05 },
    rain:     { overcast: 0.4, cloudy: 0.15, storm: 0.2, fog: 0.1, clear: 0.05 },
    storm:    { rain: 0.65, overcast: 0.25, cloudy: 0.1 },
    fog:      { clear: 0.4, cloudy: 0.35, overcast: 0.2, rain: 0.05 },
    snow:     { overcast: 0.45, cloudy: 0.3, fog: 0.1, clear: 0.15 },
  }),
});

export const WEATHER_CLIMATE = Object.freeze({
  baseC: 12,        // mean daily temperature
  diurnalC: 4,      // half the day/night swing; the day peaks at 15:00
  snowiness: 1,     // multiplies the weight of snow in the schedule (0 removes it)
});

// What a surface loses to water and snow (fraction of grip at full wetness / full puddles / full snow cover).
export const SURFACE_GRIP = Object.freeze({
  asphalt: { wet: 0.1, puddle: 0.07, snow: 0.36, ice: 0.3 },
  concrete: { wet: 0.12, puddle: 0.1, snow: 0.4, ice: 0.3 },
  paving: { wet: 0.16, puddle: 0.1, snow: 0.4, ice: 0.34 },
  metal: { wet: 0.28, puddle: 0.1, snow: 0.45, ice: 0.4 },
  grass: { wet: 0.2, puddle: 0.05, snow: 0.3, ice: 0.2 },
  dirt: { wet: 0.3, puddle: 0.15, snow: 0.3, ice: 0.2 },
});

// Per-tier budgets for the optional adapters. The core simulation is identical on every tier (gameplay must not depend on
// graphics settings); only what is drawn changes. MINIMAL is fog, sky tint and the lightning flash only.
export const WEATHER_BUDGETS = Object.freeze({
  minimal: Object.freeze({ rain: 0,    snow: 0,    splashes: 0,   surface: 0, puddles: false, ripples: false, reflection: 0,   audio: true }),
  low:     Object.freeze({ rain: 520,  snow: 420,  splashes: 0,   surface: 1, puddles: false, ripples: false, reflection: 0,   audio: true }),
  mid:     Object.freeze({ rain: 1100, snow: 760,  splashes: 56,  surface: 2, puddles: true,  ripples: false, reflection: 0.5, audio: true }),
  high:    Object.freeze({ rain: 2000, snow: 1300, splashes: 140, surface: 3, puddles: true,  ripples: true,  reflection: 1,   audio: true }),
});

export const WEATHER_TIERS = SYSTEM_TIERS;
