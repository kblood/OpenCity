import * as THREE from 'three';
import { createWeatherSystem, createWeatherEnvironment, createPrecipitation, createWetSurfaces } from '../vendor/extensions/weather/index.js';

// OpenCity's day clock and its use of the GameSystems weather extension (C13, docs/C13_WEATHER_NOTES.md). The clock, sun, moon and
// sky colours stay here; everything about the weather itself (kinds, blending, schedule, wind, wetness, lightning) is the
// extension's core, drawn by its three.js adapters: GPU rain and snow around the camera, a wet-surface hook on the city materials,
// sky/fog tint and a lightning flash on the lights that already exist. Nothing here compiles a program or adds a light at runtime.
const TAU = Math.PI * 2;
const wrap = hour => ((hour % 24) + 24) % 24;
const skies = ['#14213e', '#e59771', '#a8c9df', '#687481'].map(color => new THREE.Color(color));
const sunlight = ['#ffd4a1', '#fff0d6'].map(color => new THREE.Color(color));
const smooth = THREE.MathUtils.smoothstep;
const TIER = { HIGH: 'high', MEDIUM: 'mid', LOW: 'low', MINIMAL: 'minimal' };
// A changing sky has to keep rendering for a while after the last visible change, so a still frame is never stale.
const WET_EPSILON = 0.01;

export function createTimeWeather({ scene, renderer, hemisphere, sun, params, now, camera, tier = 'HIGH' }) {
  const daySeconds = Number(params.get('daySeconds'));
  let dayLength = daySeconds > 0 && Number.isFinite(daySeconds) ? daySeconds : 1440;
  let hour = params.has('hour') && Number.isFinite(Number(params.get('hour'))) ? wrap(Number(params.get('hour'))) : 12;
  let last = now;
  let litHour, litWet = 0, litPuddles = 0, litSnow = 0, pendingDt = 0, activeTier;
  const direction = new THREE.Vector3();
  const moon = new THREE.DirectionalLight('#a5bdff');
  const ambient = new THREE.AmbientLight('#a6b6d5');
  const baseSky = new THREE.Color();
  scene.add(moon, moon.target, ambient);
  const clock = document.createElement('time');
  clock.setAttribute('aria-label', 'City time');
  clock.style.cssText = 'position:absolute;top:12px;right:16px;color:white;text-shadow:0 1px 3px black;pointer-events:none;z-index:1';
  renderer.domElement.parentElement.append(clock);

  const seed = Number(params.get('weatherSeed'));
  // The game owns its emitter until the host exists; attachHost() then points the system at the host event bus.
  const system = createWeatherSystem({ seed: Number.isFinite(seed) && params.has('weatherSeed') ? seed : 1704, quality: TIER[tier] ?? 'high',
    defaultTransitionS: 8, emit: () => {} });
  const env = createWeatherEnvironment({ THREE, weather: system });
  const wet = createWetSurfaces({ THREE, weather: system });
  const precipitation = createPrecipitation({ THREE, scene, camera, weather: system, groundY: 0, viewportHeight: renderer.domElement.height || 1080 });
  let hostApi = null;

  // Rain or snow for tests and the first frame: a steady state with the roads already wet (or snowy) as they would be after a few minutes.
  function setKind(kind, { immediate = false } = {}) {
    if (kind === 'auto') {
      system.releaseOverride();
      system.setAuto(true);
      return system.kind;
    }
    if (!system.kinds.includes(kind)) return system.kind;
    system.setAuto(false);
    system.setWeather(kind, { transitionS: immediate ? 0 : 8 });
    if (immediate) system.step(300);
    return system.kind;
  }
  const requested = params.get('weather');
  if (requested) setKind(requested, { immediate: true });
  if (params.get('weatherAuto') === '1') setKind('auto');

  const updateClock = () => {
    const minutes = Math.floor(hour * 60);
    const label = [Math.floor(minutes / 60), minutes % 60].map(value => String(value).padStart(2, '0')).join(':');
    if (clock.textContent !== label) clock.textContent = label;
  };

  return {
    direction,
    system, wet, precipitation, env,
    get density() {
      const day = 0.62 + 0.38 * smooth(Math.sin((hour - 6) / 24 * TAU), -0.55, 0.52);
      // People stay indoors in bad weather: up to a third fewer on the street in a storm.
      return day * (1 - 0.34 * system.shelterUrgency());
    },
    get lampsOn() {
      return Math.sin((hour - 6) / 24 * TAU) < 0.16 || system.rainIntensity > 0.15 || system.snowIntensity > 0.15 ||
        system.fogDensity > 0.55 || system.stormLevel > 0.3;
    },
    /** Rain intensity 0..1 (sound, pedestrian pace, grip). Snow is separate: see precipitation. */
    get rain() { return system.rainIntensity; },
    get precipitation() { return Math.max(system.rainIntensity, system.snowIntensity); },
    get wetness() { return system.wetness; },
    get puddles() { return system.puddles; },
    get snowCover() { return system.snowCover; },
    get fog() { return system.fogDensity; },
    get kinds() { return system.kinds; },
    get auto() { return system.auto; },
    get animating() {
      const elevation = Math.sin((hour - 6) / 24 * TAU);
      return this.precipitation > 0.002 || system.transitioning || system.lightning > 0 ||
        Math.abs(system.wetness - litWet) > WET_EPSILON || Math.abs(system.puddles - litPuddles) > WET_EPSILON ||
        Math.abs(system.snowCover - litSnow) > WET_EPSILON ||
        dayLength < 240 || Math.abs(elevation) < 0.42 && dayLength < 3600;
    },
    get lightingChanged() {
      const hours = Math.abs(hour - (litHour ?? hour));
      return Math.min(hours, 24 - hours) >= 0.025;
    },
    get dark() { return 1 - smooth(direction.y, -0.10, 0.18); },
    get hour() { return hour; },
    get weather() { return system.auto && !system.overridden ? 'auto' : system.kind; },
    get kind() { return system.kind; },
    get daySeconds() { return dayLength; },
    setDaySeconds(value) { if (Number.isFinite(value) && value > 0) dayLength = value; },
    /** kind, or 'auto' for the seeded schedule. immediate also settles the surfaces (tests, saved games). */
    setWeather: setKind,
    /** Debug / cheat cycle (KeyY): the next kind, or the previous with direction -1. Returns the new kind. */
    cycle(direction = 1) {
      system.setAuto(false);
      return system.cycle(direction, { transitionS: 8 });
    },
    /** Grip multiplier for tyres on the road: wet, puddled, snowy or icy asphalt. */
    grip(surface = 'asphalt') { return system.gripScale(surface); },
    /** Apply the weather to the fog the game already has. near/far are the clear-day values. */
    applyFog(fog, near, far) { env.fogRange(fog, near, far); },
    /** Adopt the weather system into the extension host: events (weather:change, :lightning, :thunder ...) and tier changes then flow through it. */
    async attachHost(host) {
      if (hostApi) return hostApi;
      // The game steps the system itself (tick), so the host only gets the events and the tier: not weatherExtension's own update.
      hostApi = await host.load({ id: 'weather', init(ctx) {
        system.setEmitter(ctx.emit);
        return system;
      } });
      return hostApi;
    },
    /** Compile the rain/snow/splash programs (visible only for the compile) so the first storm links nothing mid-frame. */
    async prewarm(rendererToWarm = renderer, viewCamera = camera) { return precipitation.prewarm(rendererToWarm, viewCamera); },
    setHour(value) { if (Number.isFinite(value)) { hour = wrap(value); system.setTimeOfDay(hour); } },
    tick(time) {
      const dt = Math.max(0, (time - last) / 1000);
      last = time;
      hour = wrap(hour + 24 * dt / dayLength);
      // A long stall (a hidden tab) must not skip a whole weather front; the surfaces catch up over the next frames.
      const step = Math.min(dt, 30);
      system.setTimeOfDay(hour);
      system.step(step);
      pendingDt += step;
      updateClock();
    },
    light(camera, tierName) {
      litHour = hour;
      litWet = system.wetness;
      litPuddles = system.puddles;
      litSnow = system.snowCover;
      if (tierName !== activeTier) {
        activeTier = tierName;
        const next = TIER[tierName] ?? 'minimal';
        if (system.quality !== next) system.setQuality(next);
      }
      const cloud = system.cloudCover;
      const angle = (hour - 6) / 24 * TAU;
      direction.set(Math.cos(angle), Math.sin(angle), -0.39).normalize();
      const daylight = smooth(direction.y, -0.18, 0.24);
      const twilight = 1 - smooth(Math.abs(direction.y), 0.04, 0.42);
      baseSky.copy(skies[0]).lerp(skies[1], twilight * daylight).lerp(skies[2], daylight * (1 - twilight));
      env.tintSky(scene.background, baseSky, daylight);
      env.tintFog(scene.fog.color, scene.background, daylight);
      sun.color.copy(sunlight[0]).lerp(sunlight[1], smooth(direction.y, 0, 0.55));
      sun.intensity = 2.5 * smooth(direction.y, -0.02, 0.42) * system.sunlight;
      moon.intensity = (1 - daylight) * (0.53 - cloud * 0.29);
      moon.position.copy(direction).multiplyScalar(-60);
      ambient.intensity = 0.15 - daylight * 0.12;
      hemisphere.intensity = 0.42 + daylight * (1.73 - cloud * 0.57 - system.stormLevel * 0.2);
      // Lightning lights the sky through lights that already exist (never the sun: its shadow cache keys on its intensity).
      const flash = system.lightning;
      if (flash > 0) {
        env.flashLight(hemisphere, hemisphere.intensity, 2.6);
        env.flashLight(ambient, ambient.intensity, 1.1);
        env.flashLight(moon, moon.intensity, 0.9);
      }
      renderer.toneMappingExposure = 0.92 + daylight * 0.20;
      wet.setSky(scene.background);
      wet.update(pendingDt);
      precipitation.setLightLevel(0.22 + 0.78 * daylight + flash);
      precipitation.update(pendingDt);
      pendingDt = 0;
    },
    dispose() {
      ambient.removeFromParent();
      moon.removeFromParent();
      moon.target.removeFromParent();
      precipitation.dispose();
      wet.dispose();
      clock.remove();
      if (!hostApi) system.dispose();
    },
  };
}
