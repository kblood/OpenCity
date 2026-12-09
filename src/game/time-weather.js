import * as THREE from 'three';
import { createWeatherSystem, createWeatherEnvironment, createPrecipitation, createWetSurfaces } from '../vendor/extensions/weather/index.js';
import { skyBandTop } from '../vendor/extensions/far-field/index.js';
import { LIGHTING_PRESETS, createSkyDome, createSkyEnvironment, skyFeatures, skyIrradiance, skyLighting } from '../vendor/extensions/sky/index.js';

// OpenCity's day clock and its use of the GameSystems weather extension (C13, docs/C13_WEATHER_NOTES.md). The clock, sun, moon and
// sky colours stay here; everything about the weather itself (kinds, blending, schedule, wind, wetness, lightning) is the
// extension's core, drawn by its three.js adapters: GPU rain and snow around the camera, a wet-surface hook on the city materials,
// sky/fog tint and a lightning flash on the lights that already exist. Nothing here compiles a program or adds a light at runtime.
// LOOK-1: the sky is the GameSystems sky kit's dome (gradient, sun, moon, stars, one cloud layer from the weather's cloudCover)
// and, on LOW and above, scene.environment is baked from it (a face a frame, only when the sky has moved). The light
// budget is the kit's 'realistic' preset: a 3.8 sun against a 1.0 skylight by day, 0.2 at night (?light=legacy: the old
// flat 2.5 / 2.15). The skylight is shared between the hemisphere and the environment map where there is one.
const TAU = Math.PI * 2;
const wrap = hour => ((hour % 24) + 24) % 24;
const skies = ['#14213e', '#e59771', '#a8c9df', '#687481'].map(color => new THREE.Color(color));
const sunlight = ['#ffd4a1', '#fff0d6'].map(color => new THREE.Color(color));
// The zenith of a clear sky is deeper and bluer than the sky a few tens of degrees up; overcast evens it out.
const ZENITH_DAY = new THREE.Color(0.42, 0.6, 0.98), ZENITH_NIGHT = new THREE.Color(0.55, 0.6, 0.85);
// The street seen in reflections and below the horizon: asphalt and pavement, lit by the sun and the sky.
const GROUND_ALBEDO = new THREE.Color(0.105, 0.1, 0.092);
const GROUND_NIGHT = new THREE.Color(0.012, 0.010, 0.008);
const smooth = THREE.MathUtils.smoothstep;
const TIER = { HIGH: 'high', MEDIUM: 'mid', LOW: 'low', MINIMAL: 'minimal' };
// A changing sky has to keep rendering for a while after the last visible change, so a still frame is never stale.
const WET_EPSILON = 0.01;

export function createTimeWeather({ scene, renderer, hemisphere, sun, params, now, camera, tier = 'HIGH' }) {
  const presetName = params.get('light') in LIGHTING_PRESETS ? params.get('light') : 'realistic';
  const preset = LIGHTING_PRESETS[presetName];
  // ?sky=flat: the single-colour sky from before LOOK-1 (A/B runs); ?env=off: no environment map on any tier.
  const domeOn = params.get('sky') !== 'flat';
  const envAllowed = params.get('env') !== 'off';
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
  const dome = domeOn ? createSkyDome({ THREE, tier }) : null;
  if (dome) scene.add(dome.mesh);
  const moonDirection = new THREE.Vector3();
  const sky = { zenith: new THREE.Color(), colour: new THREE.Color(), ground: new THREE.Color(), sunColor: new THREE.Color(), cloud: new THREE.Color() };
  const skyState = { sunDirection: direction, moonDirection, sunColor: sky.sunColor, zenith: sky.zenith, sky: null, horizon: null,
    ground: sky.ground, cloudCover: 0, night: 0, time: 0, sunVisible: 1 };
  let skyEnv = null, envIrradiance = 0, skyTier = tier;
  // The environment map for a tier (null on MINIMAL): its size is fixed per tier so the programs that sample it never relink
  // on a rebake; a tier change to another size makes a new one (that tier change relinks anyway: shadows, LOD).
  const setEnvironment = name => {
    const { envSize, envFaces } = skyFeatures(name);
    const size = envAllowed && dome ? envSize : 0;
    if ((skyEnv?.size ?? 0) === size) return;
    skyEnv?.dispose();
    skyEnv = size ? createSkyEnvironment({ THREE, renderer, size, facesPerFrame: envFaces }) : null;
    scene.environment = skyEnv?.texture ?? null;
    envIrradiance = 0;
  };
  setEnvironment(tier);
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
    /** The sky dome (null with ?sky=flat): the far field's sky band stops at the horizon under it. */
    get skyDome() { return dome; },
    /** The environment map (null on MINIMAL and with ?env=off). */
    get skyEnvironment() { return skyEnv; },
    /** The sun's intensity at a high clear sky (the light preset's): far sea and water scale their glint by sun / sunNoon. */
    get sunNoon() { return preset.sun; },
    get lightPreset() { return presetName; },
    get animating() {
      const elevation = Math.sin((hour - 6) / 24 * TAU);
      return this.precipitation > 0.002 || system.transitioning || system.lightning > 0 || Boolean(skyEnv?.baking) ||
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
        if (tierName !== skyTier) {
          skyTier = tierName;
          dome?.setTier(tierName);
          setEnvironment(tierName);
        }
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
      const lit = skyLighting({ sunHeight: direction.y, sunlight: system.sunlight, cloudCover: cloud, stormLevel: system.stormLevel,
        envIrradiance: skyEnv ? envIrradiance : 0 }, preset);
      sun.intensity = lit.sun;
      moon.intensity = lit.moon;
      moon.position.copy(direction).multiplyScalar(-60);
      ambient.intensity = lit.ambient;
      hemisphere.intensity = lit.sky;
      scene.environmentIntensity = lit.environment;
      // Lightning lights the sky through lights that already exist (never the sun: its shadow cache keys on its intensity).
      const flash = system.lightning;
      if (flash > 0) {
        env.flashLight(hemisphere, hemisphere.intensity, 2.6);
        env.flashLight(ambient, ambient.intensity, 1.1);
        env.flashLight(moon, moon.intensity, 0.9);
      }
      renderer.toneMappingExposure = lit.exposure;
      skyState.sunVisible = smooth(direction.y, -0.03, 0.06) * system.sunlight;
      skyState.cloudCover = cloud;
      skyState.night = (1 - smooth(direction.y, -0.16, 0.02)) * (1 - 0.9 * system.fogDensity);
      // The ground's radiance as reflections and the dome below the horizon see it: lit by the sun and the sky by day,
      // by the street lights' spill at night.
      const fill = (sun.intensity * Math.max(0, direction.y) + lit.sky + lit.environment * envIrradiance * Math.PI) / Math.PI;
      sky.ground.copy(GROUND_ALBEDO).multiplyScalar(fill).add(GROUND_NIGHT);
      sky.sunColor.copy(sun.color);
      wet.setSky(scene.background);
      wet.update(pendingDt);
      precipitation.setLightLevel(0.22 + 0.78 * daylight + flash);
      precipitation.update(pendingDt);
      pendingDt = 0;
    },
    /**
     * The sky for this frame, after the far-field haze has set the fog colour (the dome's horizon is the haze, so the far
     * city melts into it). Moves the dome's uniforms and the environment bake on by a face. time: seconds (cloud drift).
     */
    drawSky(time, horizon = scene.fog.color) {
      if (!dome) return false;
      const daylight = smooth(direction.y, -0.18, 0.24);
      moonDirection.copy(direction).negate();
      // The flat clear colour reached the screen unencoded (its linear values shown as display values), so the sky players
      // knew is that darker blue: the dome takes the background through one more sRGB decode to keep it (tone mapping then
      // lifts it a little, as it does the haze it meets at the horizon). At night the plain colour stays: a city's sky glows.
      sky.colour.copy(scene.background).lerp(sky.cloud.copy(scene.background).convertSRGBToLinear(), daylight);
      sky.zenith.copy(sky.colour).multiply(sky.cloud.copy(ZENITH_NIGHT).lerp(ZENITH_DAY, daylight))
        .lerp(sky.colour, Math.min(1, skyState.cloudCover * 1.1 + system.fogDensity));
      skyState.sky = sky.colour;
      skyState.horizon = horizon;
      skyState.time = time;
      // The haze reaches the sky colour where the far-field band would (lower at night, over the city's glow).
      skyState.bandTop = skyBandTop(1 - smooth(direction.y, -0.10, 0.18));
      dome.update(skyState);
      if (!skyEnv) return false;
      envIrradiance = skyIrradiance({ zenith: sky.zenith, sky: sky.colour, horizon, cloud: dome.uniforms.skyCloudLit.value }, skyState.cloudCover);
      if (!skyEnv.state) { skyEnv.bakeNow(skyState); return true; }
      return skyEnv.update(skyState);
    },
    dispose() {
      dome?.dispose();
      skyEnv?.dispose();
      if (scene.environment === skyEnv?.texture) scene.environment = null;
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
