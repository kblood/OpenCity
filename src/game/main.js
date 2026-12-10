import { createVehicleBeams } from './vehicles/beams.js';
import { createTimeWeather } from './time-weather.js';
import * as THREE from 'three';
import { createHost } from '../vendor/extensions/host/index.js';
import { installMatrixCache } from '../vendor/extensions/lod/matrix-cache.js';
import { cityFromSettings, citySettings } from './city/tile-builder.js';
import { createCityView } from './city/view.js';
import { createJobPool } from '../vendor/extensions/stream-jobs/index.js';
import { applyFarFog, createCityFarField, createNearCull } from './city/far-field.js';
import { createStreetTrees } from './city/street-trees.js';
import { loadWorld, worldFrom } from './world/load.js';
import { createCityPhysics, DEFAULT_PHYSICS, FIXED_STEP, isPhysicsBackend, preloadPhysics } from './physics.js';
import { createCityEconomy, createMoneyHUD } from './economy/index.js';
import { createCityBusinesses } from './business/index.js';
import { createWallet } from './economy/model.js';
import { createDesktopInput } from './input.js';
import { createPlayer } from './player.js';
import { createPlayerLook } from './people/player-look.js';
import { createFollowCamera, createVehicleOrbit } from './camera.js';
import { createCityVehicles } from './vehicles/index.js';
import { vehicleModel } from './vehicles/catalog.js';
import { DAMAGE_LABELS } from './vehicles/damage.js';
import { createCombat } from './combat/index.js';
import { createCityLife, createVisibility } from './city/life.js';
import { createSocialLayer } from './social/index.js';
import { createTalkPlaces } from './social/places.js';
import { createRenderVisibility } from './render-visibility.js';
import { createSimulationScheduler } from '../systems/scheduler/index.js';
import { QUALITY, QUALITY_NAMES, qualityLevel } from './quality.js';
import { createQualityGovernor, initialTier, pixelRatioFor } from './auto-quality.js';
import { deferFacadePrograms, prepareRoot, standInFacades, warmActivation, warmCityTiles } from './activation.js';
import { setHudHidden, setHudText } from './hud-values.js';
import './style.css';
import { keyLabel, loadSettings, saveSettings } from './navigation/settings.js';
import { createNavigation } from './navigation/route.js';
import { createGamepad } from './navigation/gamepad.js';
import { hudContext } from './navigation/context.js';
import { mountOnboarding } from './navigation/onboarding.js';
import { mountNavigationHud } from './navigation/hud.js';
import { mountMissions } from './missions/index.js';
import { mountActivities } from './activities/index.js';
import { mountTransit } from './transit/index.js';
import { cityBusCabEye } from '../vendor/extensions/vehicle-render/index.js';
// BUS-2: the city bus driver can look from the driver's seat (B while driving it): the eye in the bus frame, and how far below level
// the view looks down the road.
const CAB_EYE = new THREE.Vector3(...cityBusCabEye());
const CAB_DIP = 0.06;
import { activityCourses } from './activities/courses.js';
import { createActivityProgress } from './activities/progress.js';
import { createReplayRecording } from './replay/recording.js';
import { createProps } from './props/index.js';
import { createAnimals } from './animals/index.js';
import { mountBuildLabel } from './build-info.js';
import { createCityWater } from './water/index.js';
import { createCityBuildings } from './buildings/index.js';

const elements = Object.fromEntries(['game', 'fps', 'quality', 'position', 'entry', 'capture', 'entry-message',
  'drive-hud', 'speed', 'gear', 'fuel', 'vehicle-health', 'vehicle-prompt', 'vehicle-message', 'hint-bar',
  'health', 'armor', 'weapon', 'ammo', 'crosshair', 'scope-overlay', 'fade', 'ammo-notice', 'wanted', 'wanted-description',
  'vehicle-engine', 'zone-status', 'vehicle-zones', 'tire-status', 'vehicle-tires',
  'seat-prompt', 'seat-action', 'panel-prompt', 'panel-action',
  'cargo-prompt', 'cargo-load', 'passenger-prompt']
  .map(id => [id, document.getElementById(id)]));
mountBuildLabel();
const params = new URLSearchParams(location.search);
const requestedBackend = params.get('physics');
const preferredBackend = localStorage.getItem('opencity.physics');
const backend = [requestedBackend, preferredBackend].find(isPhysicsBackend) ?? DEFAULT_PHYSICS;
const physicsSetting = document.getElementById('physics-backend');
physicsSetting.value = backend;
physicsSetting.addEventListener('change', () => {
  localStorage.setItem('opencity.physics', physicsSetting.value);
  const url = new URL(location.href);
  url.searchParams.delete('physics');
  location.assign(url);
});
const seed = Number(params.get('seed') ?? NaN);
const events = new AbortController();
const SKY = '#b7c9cd';

function showMessage(message) {
  elements['entry-message'].textContent = message;
  elements['entry-message'].hidden = !message;
}

async function start() {
  const preloadStart = performance.now();
  const physicsPreload = preloadPhysics(backend).then(() => performance.now() - preloadStart);
  const preferences = loadSettings();
  let pausedAt, pausedDuration = 0;
  const gameTime = (wallTime = performance.now()) => (pausedAt ?? wallTime) - pausedDuration;
  // R7-5: ?world=real builds the real-scale city (real-city.js). R7-6/R7-7 ported the B9 sites, the B10 shops, transit and the
  // economy; R7-7b turned water, animals, police, the map and the sound zones back on. The missions (missions/places.js) and the
  // C7 activities (activities/courses.js) run on the real downtown grid. ?realWorld=off is the R7-5 city, for A/B runs.
  // R4-5: the switches are plain data (city/tile-builder.js) so the tile workers generate this same city from them.
  const worldSettings = citySettings(params, { seed });
  const { real, realWorld } = worldSettings;
  const city = cityFromSettings(worldSettings);
  // R4-5: the city's tiles are built by a worker (city/tile-worker.js) while the rest boots; ?tileWorker=off builds them here,
  // all at once, as before. One worker: it generates its own copy of the city first, then builds the tiles nearest the spawn.
  const tileBuilds = params.get('tileWorker') !== 'off' && typeof Worker === 'function' && worldSettings.expanded ? createJobPool({
    size: Math.max(1, Math.min(4, Number(params.get('tileWorkers')) || 1)),
    spawn: () => new Worker(new URL('./city/tile-worker.js', import.meta.url), { type: 'module' }),
    init: { ...worldSettings, seed: city.seed, separateRoofs: params.get('test') === '1' && params.get('cityRoofBatch') === 'off',
      facades: params.get('facades') !== 'off' },
    onError: error => console.warn('city: tile worker failed', error),
  }) : null;
  // R7-6: the real city places its own sites and shops (real-city.js, from the slot requests in real-slots.js), so buildings are on there too.
  const buildingsOn = params.get('buildings') !== 'off';
  const world = await loadWorld(worldFrom(params), city);
  const courses = activityCourses(city);
  const activityProgress = createActivityProgress(courses);
  // L1-perf2: the scene graph composes and multiplies only what moved, and a marked rig whose pose stands still keeps its
  // bones and bone texture (lod matrix cache); ?matrixCache=off for A/B runs.
  const matrixStats = params.get('debug') === '1' ? { visited: 0, composed: 0, multiplied: 0, held: 0 } : null;
  if (params.get('matrixCache') !== 'off') installMatrixCache(THREE.Object3D, { Skeleton: THREE.Skeleton, stats: matrixStats });
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SKY);
  scene.fog = new THREE.Fog(SKY, 45, 130);
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.domElement.setAttribute('aria-label', 'Third-person city view');
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = false; // Include shadow-pass draws when the cache refreshes.
  elements.game.prepend(renderer.domElement);
  // P1: AUTO (the default) picks the start tier from the GPU and steps down while the game stays slow (auto-quality.js). A test
  // page keeps the fixed MEDIUM default unless it asks for ?autoQuality=on; ?quality= or a chosen tier turns it off.
  const testPage = params.get('test') === '1' || import.meta.env.VITE_OPENCITY_TEST === '1';
  const autoAllowed = testPage ? params.get('autoQuality') === 'on' : params.get('autoQuality') !== 'off';
  const isAuto = () => autoAllowed && !params.get('quality') && !QUALITY_NAMES.includes(preferences.quality);
  const gpuName = (() => {
    const gl = renderer.getContext();
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    try { return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ''); }
    catch { return ''; }
  })();
  const autoMemory = (() => {
    try {
      const saved = JSON.parse(localStorage.getItem('opencity.autoTier'));
      return saved?.renderer === gpuName ? saved : null;
    } catch { return null; }
  })();
  const startLevel = isAuto()
    ? initialTier({ renderer: gpuName, cores: navigator.hardwareConcurrency ?? 8, memoryGB: navigator.deviceMemory ?? 8, remembered: autoMemory?.tier })
    : qualityLevel(params.get('quality') ?? preferences.quality);
  // Debug-only leak tracing (scripts/t6a-b-leak-trace.mjs installs a setter first); no cost otherwise.
  if (params.get('trace') === '1') window.__opencityTrace = { scene, renderer, BufferGeometry: THREE.BufferGeometry, Texture: THREE.Texture, Material: THREE.Material, Object3D: THREE.Object3D };

  const camera = new THREE.PerspectiveCamera(59, 1, 0.11, 140);
  if (window.__opencityTrace) window.__opencityTrace.camera = camera;
  const hemisphere = new THREE.HemisphereLight('#e0eef0', '#8f7e68', 2.15);
  scene.add(hemisphere);
  const sun = new THREE.DirectionalLight('#fff0d6', 2.5);
  sun.position.set(-37, 58, -24);
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -39, right: 39, top: 39, bottom: -39, near: 1, far: 145 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = 0.024;
  sun.shadow.bias = -0.00015;
  sun.shadow.autoUpdate = false;
  scene.add(sun, sun.target);

  const timeWeather = createTimeWeather({ scene, renderer, hemisphere, sun, params, now: gameTime(), camera, tier: QUALITY_NAMES[startLevel] });
  // R7-7b-2: the real city's street trees are tree models (game/city/street-trees.js); ?trees=blocks keeps the old box crowns.
  city.assetTrees = worldSettings.assetTrees;
  // R4-5: a tile built after boot is uploaded between frames (activation.js prepareRoot) before it is drawn; until the facade
  // program has linked it draws a plain stand-in, as the boot tiles do (deferFacadePrograms), so no frame links it.
  let tileWake = null, tilesMayPrepare, facadesDone = false;
  const tilePrepareGate = new Promise(resolve => { tilesMayPrepare = resolve; });
  const cityView = createCityView(scene, city, { wet: timeWeather.wet, renderer, tier: QUALITY_NAMES[startLevel], tileBuilds,
    start: [city.spawns.player.position[0], city.spawns.player.position[2]],
    // Every tile is built once (tiles are never rebuilt): then the worker and its copy of the city go.
    onTileReady: () => { tileWake?.(); if (cityView.builds?.built === cityView.builds?.tiles) tileBuilds.terminate(); },
    prepareTile: async group => {
      await tilePrepareGate;
      if (!facadesDone) standInFacades(group, facadesLinked);
      await prepareRoot(renderer, scene, camera, group, events.signal);
    } });
  // The tiles the first frame draws (the start tier's stream reach around the spawn), awaited before the boot warm-up.
  const nearTiles = cityView.prepareNear(city.spawns.player.position[0], city.spawns.player.position[2], QUALITY[QUALITY_NAMES[startLevel]].distance + 18);
  const streetTrees = city.assetTrees
    ? await createStreetTrees({ scene, city, renderer, tier: QUALITY_NAMES[startLevel], url: new URL('tree-assets/', document.baseURI).href, signal: events.signal })
    : null;
  if (streetTrees) streetTrees.setQuality(QUALITY_NAMES[startLevel], QUALITY[QUALITY_NAMES[startLevel]]);
  // R4-1: the skyline to the horizon (null with ?farField=off); it fills in the background and is warmed with the city.
  const farField = createCityFarField({ scene, city, facades: cityView.facades, tier: QUALITY_NAMES[startLevel] });
  // Business, economy and activity markers relied on the old far plane (the near distance + 9 m) to cull them; they join
  // on load. Transit and the bay's water tiles stay drawn: they are real content a clear day shows (docs/evidence/r4-1).
  const nearRoots = [];
  const nearCull = farField && createNearCull(() => nearRoots);
  const farHaze = { far: 0, clearFar: 0 }, farSunColor = new THREE.Color();
  let farTiles = -1;
  const scenery = scene.children.slice();
  const beams = createVehicleBeams(scene);
  const preloadMs = await physicsPreload;
  const physicsStart = performance.now();
  const physics = await createCityPhysics(city, { backend, tier: QUALITY_NAMES[startLevel].toLowerCase() });
  performance.measure('OpenCity physics preload', { start: preloadStart, duration: preloadMs });
  performance.measure('OpenCity physics setup', { start: physicsStart, end: performance.now() });
  const orbit = createFollowCamera(camera, physics.layout);
  const vehicleOrbit = createVehicleOrbit();
  const vehicleLook = new THREE.Vector2();
  const assetsURL = new URL('avatar-assets/', document.baseURI).href;
  const host = createHost({ THREE, scene, renderer, camera, physics: physics.adapter, quality: startLevel, assetURL: p => new URL(p, document.baseURI).href });
  const scheduler = createSimulationScheduler();
  const navigation = createNavigation({ THREE, scene, scheduler });
  let navigationHud, gamepad, onboarding;
  const visibleAt = createVisibility(camera);
  const renderVisibility = createRenderVisibility(camera);
  const ambientEnabled = params.get('debug') !== '1' || params.get('ambient') !== 'off';
  const test = params.get('test') === '1' || import.meta.env.VITE_OPENCITY_TEST === '1' ? {} : undefined;
  const telemetry = params.get('telemetry') === '1'
    ? (await import('./city-loop.js')).createCityTelemetry(city) : undefined;
  if (telemetry) {
    const emit = host.emit;
    host.emit = (type, detail) => {
      telemetry.hostEvent(type, detail);
      return emit(type, detail);
    };
  }
  let spectator;
  const traceActivation = test && params.get('activationTrace') === '1';
  const legacyRender = test && params.get('renderWake') === 'legacy';
  let level = startLevel;
  let settings = QUALITY[QUALITY_NAMES[level]];
  let water = null; // C15: the city's water (water/index.js)
  let player, vehicles, combat, life, economy, moneyHUD, missions, activities, props, propsAt, transit;
  let social = null;
  let playerLook = null; // C16: the player's wardrobe and saved look (people/player-look.js)
  let businesses = null;
  let recording, captureViewer, recordingTime, openingCapture = false;
  let animals = null;
  let buildings = null;
  const captureSubscriptions = [];
  const wallet = createWallet((balance, delta) => moneyHUD?.update(balance, delta),
    amount => activityProgress.add('earned', amount));
  let perf;
  let perfRequested = params.get('perf') === '1';
  let dirty = true;
  let cabView = false;
  const cabTurn = new THREE.Quaternion(), cabLook = new THREE.Vector3(), cabAt = new THREE.Vector3();
  let starting = true;
  // R4-3: while the entry button waits for the activation warm-up the city is drawn about once a second, not every frame: the
  // warm-up shares the main thread with the game loop, and its timers and draws queue behind every frame. `?gateFrameMs=0` draws every frame.
  let loadingGate = false;
  let gateFrameAt = -Infinity;
  const gateFrameMs = Number(params.get('gateFrameMs') ?? 1000);
  let activationReady = Promise.resolve();
  let facadesLinked = Promise.resolve();
  let raf = 0;
  let idleTimer = 0;
  // R7-4: the facade atlas arrives after boot; draw a frame with it even when the loop is idle. Registered only once
  // `dirty` and everything wake() reads exist: a small atlas (MINIMAL) can land during the physics preload above.
  cityView.facadesReady.then(stats => { if (stats) { dirty = true; wake(); } });
  tileWake = () => { dirty = true; wake(); };
  let messageTimer = 0;
  let lastFrame, lastRender, fpsSince;
  let accumulator = 0;
  let fpsFrames = 0;
  let fps = 0;
  let renders = 0;
  // Debug: what made the last frame render (getState().wake), so a smoke that finds an idle page still drawing can say why.
  let wakeReasons = [];
  const debugWake = params.get('debug') === '1';
  let steps = 0;
  let onFrame = frame;
  let unprofiledFrame;
  let shadowDraw = null;
  // The draws of the last game frame, taken right after it renders. renderer.info is not reset between frames
  // (autoReset is off for the shadow pass), so off-frame renders such as impostor bakes (renderTiles) add to it
  // after the frame: read live, a quality switch in the real world reported 26-60 k "calls" for a frame of a few hundred.
  let frameDraw = { calls: 0, triangles: 0 };
  const shadowFocus = new THREE.Vector2(Infinity, Infinity);
  const shadowDirection = new THREE.Vector3();
  let sunShadowLive = false;

  async function setPerf() {
    if (perfRequested) {
      const { createPerformanceMonitor } = await import('./perf.js');
      if (!perfRequested || perf || events.signal.aborted) return;
      perf = createPerformanceMonitor({ renderer, parent: elements.game, physics: physics.adapter,
        cityPhysics: physics, cityView, player, vehicles, combat, life, scheduler, navigation, navigationHud, recording,
        getContext: () => ({ seed: city.seed, quality: QUALITY_NAMES[level] }) });
      unprofiledFrame = onFrame;
      onFrame = perf.wrapFrame(onFrame);
    } else {
      if (!perf) return;
      onFrame = unprofiledFrame;
      perf.dispose();
      perf = undefined;
    }
    cancelAnimationFrame(raf);
    raf = 0;
    dirty = true;
    wake();
  }

  function resize() {
    const width = elements.game.clientWidth;
    const height = elements.game.clientHeight;
    if (!width || !height) return;
    renderer.setPixelRatio(pixelRatioFor({ width, height, deviceRatio: window.devicePixelRatio, tierRatio: settings.pixels,
      budgetPixels: settings.budgetPixels }));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    dirty = true;
    wake();
    captureViewer?.wake();
  }

  function setTier(tier) {
    governor.setTier(QUALITY_NAMES.indexOf(tier), gameTime());
    physics.setTier(tier);
    settings = QUALITY[tier];
    elements.quality.textContent = tier;
    const { x, z } = vehicles.target;
    cityView.setQuality(settings, x, z);
    streetTrees?.setQuality(tier, settings, x, z);
    if (farField) {
      farField.setTier(tier);
      camera.far = farField.settings.far;
      cityView.setAerial(farField.settings.aerial);
      applyFarFog(scene.fog, timeWeather, tier, settings.distance);
    } else {
      camera.far = settings.distance + 9;
      scene.fog.near = settings.distance * 0.46;
      scene.fog.far = settings.distance;
    }
    sun.castShadow = renderer.shadowMap.enabled = settings.shadows;
    shadowFocus.set(Infinity, Infinity);
    shadowDraw = null;
    player.setShadows(settings.shadows);
    beams.setQuality(tier);
    combat.setQuality(tier);
    vehicles.updateLOD(vehicles.target, tier);
    scheduler.setQuality(tier);
    life.setQuality(tier);
    social?.setQuality(tier);
    economy?.setQuality(tier);
    transit?.setQuality(tier);
    businesses?.setQuality(tier);
    recording?.setTier(tier);
    props?.setTier(tier);
    animals?.setQuality(tier);
    water?.setTier(tier.toLowerCase());
    buildings?.setQuality(tier, settings.distance);
    resize();
  }

  function setQuality(next) {
    level = next;
    host.setQuality(level);
  }

  const governor = createQualityGovernor({ tier: startLevel, onStep(next, verdict) {
    setQuality(next);
    navigationHud?.invalidate();
    try { localStorage.setItem('opencity.autoTier', JSON.stringify({ tier: next, renderer: gpuName })); }
    catch { /* not remembered */ }
    host.emit('quality:auto-step', { tier: QUALITY_NAMES[next], meanMs: verdict.meanMs });
    vehicleMessage(`Low frame rate: quality lowered to ${QUALITY_NAMES[next]}. Esc › Settings to choose.`);
  } });
  governor.setEnabled(isAuto(), 0);

  function updateShadow(x, z, changed) {
    // sun.castShadow stays on for the tier (setTier). Toggling it at dusk and dawn changed the shadow count every
    // lit program is keyed on and relinked them all in one frame (A7g); a dark sun just stops refreshing its map.
    const cast = settings.shadows && sun.intensity > 0.015;
    if (sunShadowLive !== cast) {
      sunShadowLive = cast;
      shadowFocus.set(Infinity, Infinity);
    }
    const sx = Math.round(x / 8) * 8;
    const sz = Math.round(z / 8) * 8;
    const direction = timeWeather.direction;
    if (cast && !changed && sx === shadowFocus.x && sz === shadowFocus.y && shadowDirection.dot(direction) > 0.99966) return;
    shadowDirection.copy(direction);
    shadowFocus.set(sx, sz);
    sun.target.position.set(sx, 0, sz);
    sun.position.copy(direction).multiplyScalar(74).add(sun.target.position);
    if (cast) sun.shadow.needsUpdate = renderer.shadowMap.needsUpdate = true;
  }

  function wake() {
    clearTimeout(idleTimer);
    if (pausedAt === undefined && !starting && !raf && !document.hidden && vehicles && !events.signal.aborted) raf = requestAnimationFrame(onFrame);
  }

  function vehicleMessage(text) {
    const element = elements['vehicle-message'];
    clearTimeout(messageTimer);
    element.textContent = text;
    element.hidden = !text;
    if (text) messageTimer = setTimeout(() => { element.hidden = true; }, 3800);
  }

  function stopClock(holdSimulation = false) {
    cancelAnimationFrame(raf);
    clearTimeout(idleTimer);
    raf = 0;
    lastRender = fpsSince = undefined;
    fpsFrames = 0;
    if (!holdSimulation) { lastFrame = undefined; accumulator = 0; }
    perf?.pause();
    governor.pause(gameTime());
  }

  // A bus or train passenger (or the metro driver) keeps the camera inside the vehicle: no roof is cut away, so it must never rise
  // over it. transit.cabin is the box to stay in.
  const rideFraming = () => {
    const cabin = transit?.cabin;
    return cabin ? { cabin } : null;
  };

  function animatePlayerIdle() {
    return settings.idleHz > 0 && (legacyRender || input.locked || gamepad?.using) && !vehicles.driving;
  }

  function render(now, alpha) {
    const dt = lastRender === undefined ? FIXED_STEP : Math.min(0.1, (now - lastRender) / 1000);
    const aiming = combat.aiming;
    player.renderPose(alpha, dt, animatePlayerIdle(), aiming, combat.aimPoint, combat.reloading);
    props?.sync();
    vehicles.setWeatherLighting(timeWeather.lampsOn);
    vehicles.render(timeWeather.lampsOn ? beams.collect : undefined);
    transit?.render(now / 1000);
    const position = vehicles.target;
    const drive = vehicles.current;
    const inCab = cabView && Boolean(drive) && vehicles.driver && drive.modelId === 'city_bus';
    if (cabView && !inCab) {
      cabView = false;
      orbit.reset();
    }
    if (inCab) {
      // the driver's eye, turned with the bus; the orbit's yaw (look back, the right stick) turns the head
      cabTurn.fromArray(drive.quaternion);
      camera.position.copy(CAB_EYE).applyQuaternion(cabTurn).add(cabAt.fromArray(drive.position));
      cabLook.set(Math.sin(vehicleOrbit.yaw), -CAB_DIP, Math.cos(vehicleOrbit.yaw)).applyQuaternion(cabTurn).add(camera.position);
      if (camera.fov !== preferences.fov) { camera.fov = preferences.fov; camera.updateProjectionMatrix(); }
      camera.lookAt(cabLook);
    } else if (drive) {
      const chase = vehicleModel(drive.modelId).chase;
      const cue = !preferences.reducedMotion && activities?.cue(now, level);
      const framing = cue ? { boom: chase.boom * cue.boom, lift: chase.lift + cue.lift } : chase;
      orbit.update(position, vehicles.heading + vehicleOrbit.yaw, vehicleOrbit.pitch, dt, drive, false,
        framing, preferences.fov, preferences.reducedMotion);
    } else orbit.update(position, player.viewYaw, player.viewPitch - (aiming && preferences.shake && !preferences.reducedMotion ? combat.recoil : 0),
      dt, null, aiming, rideFraming(), preferences.fov, preferences.reducedMotion, combat.zoom);
    navigationHud?.draw(now, level);
    combat.render(dt);
    animals?.render(dt);
    renderVisibility.update();
    let hudStart = perf && performance.now();
    const hud = vehicles.hud();
    setHudHidden(elements['drive-hud'], !vehicles.driver);
    // one place decides what the player can reach: on foot only, never while riding a bus or train, aiming or dead
    const context = hudContext({ driver: Boolean(vehicles.driver), inCar: Boolean(drive), ridingTransit: Boolean(transit?.riding), aiming, dead: combat.dead, hud });
    onboarding?.update(now, {
      mode: context.mode, armed: combat.selectedWeapon !== 'fists', weapon: combat.weaponKind,
      nearby: context.nearby, passenger: context.passenger, exit: hud.exit, transferring: hud.transferring, hidePrompt: context.hidePrompt, position, sprinting: !drive && input.sprint && input.forward !== 0,
      speed: Math.abs(drive?.speed ?? 0), aiming,
      playing: pausedAt === undefined && !captureViewer && !spectator && (input.locked || Boolean(gamepad?.using)),
    });
    // at most one car line: with an F prompt up, the passenger seat is folded into it ('enter') or not on offer
    setHudHidden(elements['seat-prompt'], !context.passenger || Boolean(context.nearby));
    if (context.passenger) setHudText(elements['seat-action'], `Ride as a passenger (${context.passenger.replace('-', ' ')} seat)`);
    setHudHidden(elements['panel-prompt'], !context.panel);
    if (context.panel) setHudText(elements['panel-action'], context.panel[0].toUpperCase() + context.panel.slice(1));
    setHudHidden(elements['cargo-prompt'], !context.cargo);
    if (context.cargo) setHudText(elements['cargo-load'], `${context.cargo.items.length} stored · ${context.cargo.massKg.toFixed(2)} kg`);
    setHudHidden(elements['passenger-prompt'], !drive || vehicles.driver);
    const wanted = life.wanted;
    if (elements.wanted.dataset.state !== wanted.state) elements.wanted.dataset.state = wanted.state;
    const stars = '★'.repeat(wanted.stars) + '☆'.repeat(5 - wanted.stars);
    if (elements.wanted.textContent !== stars) {
      setHudText(elements.wanted, stars);
      elements.wanted.setAttribute('aria-label', `Wanted level ${wanted.stars} of 5`);
    }
    const description = wanted.description;
    const notice = wanted.changedDescription ? 'Description broken' : description ? `${description.color} ${description.label}` : '';
    setHudHidden(elements['wanted-description'], !notice);
    if (notice) setHudText(elements['wanted-description'], notice);
    perf?.recordHud(hudStart);
    life.render(position, timeWeather.lampsOn, timeWeather.lampsOn ? beams.collect : undefined, legacyRender);
    recording?.sample(now, position, drive?.id);
    beams.render(timeWeather.lampsOn);
    hudStart = perf && performance.now();
    if (drive) {
      setHudText(elements.speed, Math.round(Math.abs(drive.speed) * 3.6));
      setHudText(elements.gear, drive.gear === -1 ? 'R' : drive.gear === 0 ? 'N' : drive.gear);
      setHudText(elements.fuel, `${hud.core.fuel.amountL.toFixed(1)} L`);
      setHudText(elements['vehicle-health'], `${Math.round(drive.health * 100)}%`);
      setHudText(elements['vehicle-engine'], `${Math.round(drive.engineHealth * 100)}% · ${DAMAGE_LABELS[drive.engineStage]}`);
      let zones = '';
      for (const zone in drive.zones) {
        const damage = drive.zones[zone];
        if (damage > 0) zones += `${zones ? ' · ' : ''}${zone[0].toUpperCase()}${zone.slice(1)} ${Math.ceil(damage * 100)}%`;
      }
      setHudHidden(elements['zone-status'], !zones);
      if (zones) setHudText(elements['vehicle-zones'], zones);
      let tires = '';
      for (const wheel in drive.tires) {
        const tire = drive.tires[wheel];
        if (tire.state !== 'intact') tires += `${tires ? ' · ' : ''}${wheel} ${tire.state === 'punctured' ? `${Math.ceil(tire.pressure * 100)}%` : tire.state}`;
      }
      setHudHidden(elements['tire-status'], !tires);
      if (tires) setHudText(elements['vehicle-tires'], tires);
    }
    perf?.recordHud(hudStart);
    timeWeather.light(camera, QUALITY_NAMES[level]);
    if (farField) applyFarFog(scene.fog, timeWeather, farField.tier, settings.distance, farHaze);
    else timeWeather.applyFog(scene.fog, settings.distance * 0.46, settings.distance);
    water?.render(dt, now);
    // LOOK-1: the sky dome over the haze (hidden under water, where the water's fog is the view) and its environment bake.
    if (timeWeather.skyDome) timeWeather.skyDome.mesh.visible = !water?.underwater;
    timeWeather.drawSky(now / 1000);
    cityView.setWeather(timeWeather);
    streetTrees?.setWeather(timeWeather);
    streetTrees?.update(position.x, position.z);
    combat.pedestrians.keepCameraClear(camera.position);
    updateShadow(position.x, position.z, cityView.updateVisibility(position.x, position.z));
    if (farField) {
      if (farTiles !== cityView.shownVersion) { farTiles = cityView.shownVersion; farField.setNearTiles(cityView.shownTiles); }
      farField.setFocus(position.x, position.z, settings.distance);
      // The haze scale: the weather's (farHaze), or the underwater fog's when the water replaced the scene fog.
      // The sky band only over the far-field haze (not under the water's own fog).
      farField.update({ camera, height: renderer.domElement.height, fog: scene.fog.near >= 0 ? scene.fog : farHaze, clearFar: farHaze.clearFar, dark: timeWeather.dark,
        time: now / 1000, sky: scene.fog.near < 0 && scene.background?.isColor ? scene.background : null, skyDome: Boolean(timeWeather.skyDome?.mesh.visible) });
      farSunColor.copy(sun.color).multiplyScalar(Math.max(0.04, sun.intensity / timeWeather.sunNoon));
      farField.setSeaLighting({ sunDirection: timeWeather.direction, sunColor: farSunColor, sunStrength: sun.intensity / timeWeather.sunNoon,
        sky: scene.background?.isColor ? scene.background : undefined, horizon: scene.fog.color });
      nearCull.update(camera, settings.distance + 9);
      cityView.setAerial(farField.uniforms.farAerial.value.x);
    }
    const refresh = settings.shadows && renderer.shadowMap.needsUpdate;
    renderer.info.reset();
    renderer.render(scene, camera);
    frameDraw = drawStats();
    if (!renders) performance.measure('OpenCity first frame', { start: 0, end: performance.now() });
    if (refresh) shadowDraw = drawStats();
    dirty = false;
    lastRender = now;
    renders++;
    if (!captureViewer && !spectator) governor.frame(now);
    fpsFrames++;
    fpsSince ??= now;
    hudStart = perf && performance.now();
    const text = `${position.x.toFixed(1)} / ${position.y.toFixed(1)} / ${position.z.toFixed(1)}`;
    setHudText(elements.position, text);
    if (now - fpsSince >= 500) {
      fps = Math.round(1000 * fpsFrames / (now - fpsSince));
      setHudText(elements.fps, fps);
      fpsFrames = 0;
      fpsSince = now;
    }
    perf?.recordHud(hudStart);
  }

  function telemetryCounts() {
    let objects = 0;
    scene.traverse(() => objects++);
    return { bodies: physics.adapter.bodyCount, objects, ...renderer.info.memory };
  }

  function frame(now, forceRender = false) {
    raf = 0;
    if (pausedAt !== undefined || document.hidden) return;
    if (loadingGate && !forceRender) {
      const wait = gateFrameMs - (performance.now() - gateFrameAt);
      if (wait > 0) {
        idleTimer = setTimeout(wake, wait);
        return;
      }
      gateFrameAt = performance.now();
    }
    physics.updateTiles(vehicles.target);
    now = gameTime(now);
    recordingTime = now;
    navigation.update(now, vehicles.target, level, life.navigation, vehicles.driver ? vehicles.heading : undefined);
    timeWeather.tick(now);
    if (economy?.arresting) input.clear();
    const movedOnFoot = !vehicles.driving && player.readInput();
    const lifeChanged = life.tick(now / 1000, { observer: (test && life.observerOverride()) || vehicles.target, enabled: ambientEnabled, density: timeWeather.density, rain: timeWeather.rain,
      running: Boolean(spectator) || (input.locked || gamepad?.using) && !combat.dead, lodDirty: dirty, legacyRender,
      inView: renderVisibility.includes });
    const combatChanged = combat.tick(now, legacyRender ? undefined : renderVisibility.includes);
    social?.frame(now / 1000);
    transit?.tick(now / 1000, { ambient: ambientEnabled });
    const economyChanged = economy?.tick(now, input.locked && !spectator);
    const businessChanged = businesses?.tick(now, input.locked && !spectator && !economy?.arresting, { arrested: Boolean(economy?.arresting) });
    missions?.tick(now, !spectator && (input.locked || gamepad?.using));
    if (buildings?.tick(now, input.locked && !spectator)) { dirty = true; wake(); }
    props.update(propsAt === undefined ? 0 : Math.min(0.1, (now - propsAt) / 1000));
    propsAt = now;
    const animalsChanged = animals?.tick(now / 1000, { running: Boolean(spectator) || (input.locked || gamepad?.using) && !combat.dead });
    const simulate = player.active || vehicles.active || combat.physical || life.activePhysics() || props.active || Boolean(water?.active);
    if (simulate) {
      accumulator += lastFrame === undefined ? FIXED_STEP : Math.min(0.1, (now - lastFrame) / 1000);
      lastFrame = now;
      while (accumulator >= FIXED_STEP) {
        vehicles.step();
        accumulator -= FIXED_STEP;
        steps++;
      }
      vehicles.refresh();
    } else {
      accumulator = 0;
      lastFrame = undefined;
    }
    // The waves' idle redraw is ambient motion: a debug ambient=off fixture holds still (the water still draws with every other frame).
    const waterChanged = (water?.tick(now) ?? false) && ambientEnabled;
    const activityChanged = activities?.tick(now, !spectator && (input.locked || gamepad?.using), QUALITY_NAMES[level]);

    if (telemetry) telemetry.sampleFrame(now / 1000, life.telemetryAgents, telemetryCounts, QUALITY_NAMES[level]);

    const drive = vehicles.current;
    let movedInVehicle = false;
    if (drive) {
      input.takeLook(vehicleLook);
      movedInVehicle = vehicleOrbit.update(now, drive.speed, vehicleLook, input.lookBack);
    }
    const active = player.active || player.settling || vehicles.active || combat.continuous || Boolean(water?.active);
    const visibleMotion = !legacyRender && (life.visualActivity || combat.pedestrians.visualActivity || timeWeather.animating ||
      animatePlayerIdle() || vehicleOrbit.animating || props.visualActivity || Boolean(animals?.visualActivity) || Boolean(transit?.active));
    const idleHz = legacyRender ? Math.max(settings.idleHz, combat.idleHz, life.idleHz, timeWeather.precipitation > 0.01 ? 30 : 0)
      : Math.max(combat.idleHz, life.idleHz, ambientEnabled ? water?.idleHz ?? 0 : 0);
    const idleDelay = idleHz > 0 ? 1000 / idleHz : Infinity;
    const maintenance = legacyRender ? now - lastRender >= Math.min(2498, idleDelay - 2) : timeWeather.lightingChanged || waterChanged;
    if (forceRender || dirty || maintenance || lifeChanged || economyChanged || businessChanged || combatChanged || activityChanged ||
        animalsChanged || movedOnFoot || movedInVehicle || active || visibleMotion || orbit.settling || legacyRender && simulate) {
      if (debugWake) {
        wakeReasons = Object.entries({ forceRender, dirty, maintenance, lifeChanged, economyChanged, businessChanged, combatChanged,
          activityChanged, animalsChanged, movedOnFoot, movedInVehicle, active, orbitSettling: orbit.settling, simulate,
          lifeVisual: life.visualActivity, pedestriansVisual: combat.pedestrians.visualActivity, weatherAnimating: timeWeather.animating,
          playerIdle: !legacyRender && animatePlayerIdle(), vehicleOrbit: vehicleOrbit.animating, propsVisual: props.visualActivity,
          animalsVisual: animals?.visualActivity, transit: transit?.active, legacyRender }).filter(([, on]) => on).map(([name]) => name);
        if (combatChanged) wakeReasons.push(...combat.wokeBy.map(part => `combat.${part}`));
      }
      render(now, simulate ? accumulator / FIXED_STEP : 1);
    }
    recordingTime = undefined;
    if (active || visibleMotion || missions?.active || activities?.active || economy?.arresting || orbit.settling || vehicleOrbit.animating) wake();
    else {
      const idleAt = (legacyRender ? lastRender : now) + idleDelay - 5;
      const next = Math.min(idleAt, vehicleOrbit.wakeAt, now + 2500);
      if (Number.isFinite(next)) idleTimer = setTimeout(wake, Math.max(0, next - gameTime()));
      if (!idleHz) {
        fps = 0;
        fpsSince = undefined;
        fpsFrames = 0;
        setHudText(elements.fps, 0);
      }
    }
  }

  function drawStats() {
    const { calls, triangles } = renderer.info.render;
    return { calls, triangles };
  }

  const input = createDesktopInput({
    canvas: renderer.domElement, button: elements.capture, wake, preferences,
    onPause: () => navigationHud?.menu.toggle(),
    onKeyboard: () => gamepad?.keyboard(),
    onGesture: () => combat?.unlock(),
    onClear() { if (pausedAt === undefined && vehicleOrbit.reset()) dirty = true; },
    onQuality: () => {
      const next = (level + QUALITY_NAMES.length - 1) % QUALITY_NAMES.length;
      preferences.quality = QUALITY_NAMES[next];
      saveSettings(preferences);
      governor.setEnabled(false);
      setQuality(next);
      navigationHud?.invalidate();
    },
    onAction: action,
    onStatus({ locked, enabled, message }) {
      elements.entry.hidden = locked || !enabled || gamepad?.using;
      if (locked) elements.capture.blur();
      showMessage(message);
      dirty = true;
    },
  });

  function pauseGameplay(paused, resume = true) {
    if (paused) {
      if (pausedAt !== undefined) return;
      pausedAt = performance.now();
      input.setEnabled(false);
      stopClock(true);
    } else {
      if (pausedAt === undefined) return;
      pausedDuration += performance.now() - pausedAt;
      input.setEnabled(true);
      pausedAt = undefined;
      if (resume && !gamepad?.using) input.capture();
      navigationHud.invalidate();
      dirty = true;
      wake();
    }
  }

  function recordEvent(type, id, data) {
    recording?.event(recordingTime ?? gameTime(), type, id, data);
  }

  function openCapture(mode, fromPause = false) {
    if (!recording || captureViewer || openingCapture || (!fromPause && pausedAt !== undefined)) return 'Finish the current menu first.';
    const tier = QUALITY_NAMES[level];
    if (mode === 'replay' && !recording.enabled) return 'Crash replay is available on Low, Medium and High.';
    const focus = vehicles.target.clone();
    let session;
    if (mode === 'replay') {
      recording.sample(gameTime(), focus, vehicles.current?.id, true);
      session = recording.session();
      if (!session) return 'There is no replay yet. Play for a moment and try again.';
    }
    if (!fromPause) pauseGameplay(true);
    openingCapture = true;
    import('./replay/viewer.js').then(({ openCaptureViewer }) => {
      if (events.signal.aborted) return;
      captureViewer = openCaptureViewer({
        mode, renderer, playScene: scene, scenery, liveCamera: camera, liveFocus: focus, layout: physics.layout,
        quality: tier, preferences, session, vehicles, parent: elements.game,
        frameScene(at, replay) {
          renderer.info.reset();
          if (replay) updateShadow(at.x, at.z, cityView.updateVisibility(at.x, at.z) || settings.shadows);
        },
        onClose() {
          captureViewer = null;
          if (mode === 'replay') {
            cityView.updateVisibility(focus.x, focus.z);
            shadowFocus.set(Infinity, Infinity);
          }
          pauseGameplay(false);
        },
      });
    }).catch(error => {
      if (events.signal.aborted) return;
      console.error(error);
      pauseGameplay(false, false);
      vehicleMessage('Could not open the capture viewer.');
    }).finally(() => {
      openingCapture = false;
    });
  }

  function action(code, shifted) {
    if (code === 'KeyV' || code === 'KeyZ') {
      const problem = openCapture(code === 'KeyV' ? 'replay' : 'photo');
      if (problem) vehicleMessage(problem);
      return;
    }
    if (!combat || combat.dead || economy?.arresting) return;
    if (vehicles.driving && (code === 'Comma' || code === 'Period')) onboarding?.radioChanged();
    if (code === 'KeyB' && vehicles.driver && vehicles.current?.modelId === 'city_bus') {
      cabView = !cabView;
      orbit.reset();
      dirty = true;
      wake();
      return;
    }
    try {
      // F at a car's door (its "Get in" prompt is up, a metre or two away) is the car's, not a bus dwelling up to 16 m off: in the real
      // world the Wren Flat bay is by the Central stop, and F there boarded the D1 instead of getting into the car at the bay.
      const atCarDoor = code === 'KeyF' && !transit?.riding && !vehicles.driving && Boolean(vehicles.hud().nearby);
      if (!atCarDoor && transit?.action(code, shifted)) { dirty = true; wake(); return; }
      if (missions?.action(code)) { dirty = true; wake(); return; }
      if (businesses?.action(code)) { dirty = true; wake(); return; } // before activities and transit: J at a counter, pump or ATM is the shop's
      if (activities?.action(code, shifted)) { dirty = true; wake(); return; }
      // A shop counter in reach (its J prompt is the one on screen) before a bus shift from a stop up to 22 m away: the real world's
      // Wren Flat garage desk stands by a bus stop, and J there started a shift instead of opening the garage.
      if (economy?.action(code)) { dirty = true; wake(); return; }
      if (transit?.job(code)) { dirty = true; wake(); return; }
      if (buildings?.action(code)) { dirty = true; wake(); return; }
      if (social?.action(code)) { dirty = true; wake(); return; }
      if (animals?.action(code)) { dirty = true; wake(); return; }
      if (code === 'KeyF') vehicles.toggle(shifted);
      if (code === 'KeyE' && !combat.aiming) vehicles.togglePart();
      if (code === 'KeyX' && !combat.aiming) vehicles.transferCargo(false);
      if (code === 'KeyT' && !combat.aiming) vehicles.transferCargo(true);
      if (code === 'KeyG' && vehicles.recover() && vehicles.driving) {
        input.clear();
        orbit.reset();
      }
      if (code === 'KeyK') vehicles.quickSave();
      if (code === 'KeyL') {
        vehicles.quickLoad();
        accumulator = 0;
        lastFrame = undefined;
      }
      if (code === 'KeyY') {
        // Debug weather cycle: clear > cloudy > overcast > rain > storm > fog > snow (Shift goes back).
        vehicleMessage(`Weather: ${timeWeather.cycle(shifted ? -1 : 1)}`);
      }
      combat.action(code);
    } catch (error) {
      vehicleMessage(error.message);
    }
    dirty = true;
    wake();
  }

  function dispose() {
    streetTrees?.dispose();
    stopClock();
    captureViewer?.dispose();
    for (const unsubscribe of captureSubscriptions) unsubscribe();
    perf?.dispose();
    clearTimeout(messageTimer);
    missions?.dispose();
    activities?.dispose();
    transit?.dispose();
    onboarding?.dispose();
    input.dispose();
    navigationHud?.dispose();
    navigation.dispose();
    economy?.dispose();
    buildings?.dispose();
    businesses?.dispose();
    social?.dispose();
    life?.dispose();
    combat?.dispose();
    vehicles?.dispose();
    scheduler.dispose();
    playerLook?.dispose();
    player?.dispose();
    host.dispose();
    physics.dispose();
    water?.dispose();
    timeWeather.dispose();
    beams.dispose();
    props?.dispose();
    animals?.dispose();
    cityView.dispose();
    sun.shadow.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }

  window.addEventListener('pagehide', event => {
    if (event.persisted) {
      input.clear();
      stopClock(pausedAt !== undefined);
    } else {
      events.abort();
      dispose();
    }
  }, { signal: events.signal });
  window.addEventListener('pageshow', event => { if (event.persisted) wake(); }, { signal: events.signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      input.clear();
      stopClock(pausedAt !== undefined);
    } else {
      dirty = true;
      wake();
    }
  }, { signal: events.signal });

  // Boot stages as performance measures ('OpenCity boot <stage>'), for start-up profiles (scripts/l1-perf-probe.mjs --boot).
  const bootStage = async (name, work) => {
    const start = performance.now();
    try { return await work(); } finally { performance.measure(`OpenCity boot ${name}`, { start, end: performance.now() }); }
  };
  try {
    player = await bootStage('player', () => createPlayer({
      scene, physics: physics.adapter, input, assetsURL, spawn: city.spawns.player, signal: events.signal,
      onTeleport() { activities?.resetSample(); orbit.reset(); dirty = true; wake(); },
    }));
    playerLook = createPlayerLook({ player, host, accessoriesURL: new URL('assets/characters/accessories.json', document.baseURI).href });
    vehicles = createCityVehicles({
      timeWeather, activities: activityProgress,
      city, scene, renderer, physics: physics.adapter, player, input, emit: host.emit, message: vehicleMessage, test, economy: wallet,
      quality: QUALITY_NAMES[level],
      onLOD: traceActivation ? (id, from, to) => host.emit('vehicle:lod', { id, from, to }) : undefined,
      onReplayDamage: (id, damage) => recordEvent('damage', id, damage),
      invalidate() { dirty = true; wake(); },
      compile: root => prepareRoot(renderer, scene, camera, root),
      stepWorld(dt) {
        water?.beforeStep(dt);
        player.beforeStep();
        physics.adapter.stepFixed(dt);
        player.afterStep();
        host.update(dt);
      },
    });
    vehicles.prefetchModels(QUALITY_NAMES[level], events.signal);
    combat = await bootStage('combat', () => createCombat({
      rain: () => timeWeather.rain,
      camera, renderer, city, scene, assetsURL, signal: events.signal, host, physics: physics.adapter,
      player, vehicles, input, hud: elements, wake, scheduler, visibleAt, test,
      canCross: (id, jaywalk) => life?.canCross(id, jaywalk),
      wanted: () => life?.wanted.stars ?? 0,
      gamepadActive: () => Boolean(gamepad?.using),
      spectator: () => Boolean(spectator),
      ambientTrace: (from, to) => life?.trace(from, to),
      ambientDamage: (hit, amount, options) => life?.damage(hit, amount, options), gameTime,
      // A weapon bought or restored after activation links and uploads off the frame, as a late car does.
      compile: root => prepareRoot(renderer, scene, camera, root, events.signal),
    }));
    vehicles.setInventory(combat.inventory);
    // C15: the sea, harbour, canal and park water: cars float and sink, the player swims (docs/C15_WATER_NOTES.md).
    if (city.water && params.get('water') !== 'off') {
      water = createCityWater({ city, scene, camera, renderer, adapter: physics.adapter, emit: host.emit,
        tier: QUALITY_NAMES[level].toLowerCase(), timeWeather, sun, vehicles });
      player.setWater(water.swim);
    }
    life = await bootStage('life', () => createCityLife({ city, scene, renderer, vehicles, combat, physics: physics.adapter, host, scheduler,
      assetsURL, signal: events.signal, visibleAt, test,
      telemetry: Boolean(telemetry),
      requestShadow() { renderer.shadowMap.needsUpdate = true; },
      onRoute: traceActivation ? (id, from, to) => host.emit('traffic:route', { id, from, to }) : undefined }));
    // V2: people notice, talk, react; Digit4-6 greet / compliment / insult (docs/V2_SOCIAL_NOTES.md).
    if (params.get('social') !== 'off') social = createSocialLayer({ host, scheduler, physics: physics.adapter, vehicles, player, combat, life, parent: elements.game, camera,
      subtitles: () => preferences.subtitles && params.get('captions') !== 'off', seed: city.seed,
      voicesURL: params.get('voices') === 'off' ? null : params.get('voices') || new URL('audio/voices/manifest.json', document.baseURI).href,
      // V1: talking to one person (Digit7; docs/V1_TALK_NOTES.md). Effects go through existing systems only.
      timeWeather, riding: () => Boolean(transit?.riding), keyLabel: code => keyLabel(preferences.bindings[code] ?? code),
      talkHooks: createTalkPlaces({ city, navigation, wallet, message: vehicleMessage,
        businesses: () => businesses, transit: () => transit, economy: () => economy }) });
    social?.setRain(() => timeWeather.rain);
    social?.setQuality(QUALITY_NAMES[level]);
    props = createProps({ parent: scene, city, adapter: physics.adapter, vehicles, player, emit: host.emit, cityView, tier: QUALITY_NAMES[level] });
    physics.onTileLeave(tile => props.resetTile(tile));
    host.on('city:quick-load', () => { props.reset(); dirty = true; });
    // C14: real-world cats and dogs (creature-kit) that read the player's approach; E feeds, then pets (docs/C14_ANIMALS_NOTES.md).
    // ?debug=1&ambient=off (the ambient-free fixture) has no ambient animals either, as it has no traffic or pedestrians.
    if (params.get('animals') !== 'off' && ambientEnabled && (!real || realWorld)) animals = createAnimals({ scene, camera, city, host, player, vehicles, scheduler,
      parent: elements.game, prepare: root => prepareRoot(renderer, scene, camera, root, events.signal), tier: QUALITY_NAMES[level],
      aiming: () => combat.aiming, keyLabel: () => keyLabel(preferences.bindings.KeyE ?? 'KeyE'),
      hints: () => params.get('animalHints') !== 'off', captions: () => preferences.subtitles && params.get('captions') !== 'off',
      signal: events.signal });
    recording = createReplayRecording({ vehicles, pedestrians: combat.pedestrians, player, burning: combat.replayFire,
      timing: Boolean(test) || params.get('debug') === '1' });
    captureSubscriptions.push(
      host.on('vehicle:impact', detail => {
        if (detail.id === vehicles.current?.id && detail.speed >= 3) recordEvent('impact', detail.id, detail.speed);
      }),
      host.on('damage:glass', detail => recordEvent('glass', detail.id, { part: detail.part, state: detail.state })),
      host.on('damage:lamp', detail => recordEvent('lamp', detail.id, { part: detail.part, state: detail.state })),
      host.on('damage:part-detached', detail => recordEvent('debris', detail.id, detail.part)),
      host.on('vehicle:engine-stage', detail => recordEvent('stage', detail.id, detail.stage)),
      host.on('combat:engine-fire', detail => recordEvent('fire', detail.id)),
      host.on('combat:extinguished', detail => recordEvent('extinguished', detail.id)),
      host.on('combat:explosion', detail => {
        recordEvent('extinguished', detail.id);
        recordEvent('explosion', detail.id, detail);
      }),
    );
    moneyHUD = createMoneyHUD(elements.game);
    const sceneCount = scene.children.length;
    if (!real || city.economy) economy = createCityEconomy({ scene, camera, physics: physics.adapter, city, vehicles, combat, life, host,
      wallet, hud: moneyHUD, message: vehicleMessage, input, wake, pause: pauseGameplay,
      shopKey: () => keyLabel(preferences.bindings.KeyJ ?? 'KeyJ'), renderer, player, look: playerLook, clock: timeWeather });
    // B9: doors, locks, interiors, lights, garages and rentals (docs/B9_BUILDINGS_NOTES.md).
    if (buildingsOn && city.buildingSites?.length) {
      buildings = createCityBuildings({ scene, city, physics, vehicles, host, wallet, parent: elements.game, message: vehicleMessage,
        pause: pauseGameplay, timeWeather, life, tier: QUALITY_NAMES[level], shopKey: () => keyLabel(preferences.bindings.KeyJ ?? 'KeyJ'), test,
        facades: cityView.facades });
      buildings.setQuality(QUALITY_NAMES[level], settings.distance);
    }
    if (!real || city.businessLots) businesses = createCityBusinesses({ scene, camera, city, physics, vehicles, combat, life, host, wallet, parent: elements.game, message: vehicleMessage,
      input, wake, pause: pauseGameplay, timeWeather, tier: QUALITY_NAMES[level], shopKey: () => keyLabel(preferences.bindings.KeyJ ?? 'KeyJ'),
      subtitles: () => preferences.subtitles, buildings: city.buildings ?? null, test });
    scenery.push(...scene.children.slice(sceneCount));
    nearRoots.push(...scene.children.slice(sceneCount).filter(root => root.name === 'Businesses' || root.name === 'City economy'));
    navigationHud = mountNavigationHud({
      city, navigation, preferences, vehicles, player, life, host, soundPanel: combat.soundPanel, timeWeather,
      onPause: pauseGameplay,
      capture: openCapture,
      stats: () => activities?.rows() ?? [],
      controls: { cards: () => onboarding?.cards() ?? [], restartTips: () => onboarding?.restartTips() },
      apply(key) {
        if (key === 'quality') {
          governor.setEnabled(isAuto(), gameTime());
          if (!isAuto()) setQuality(qualityLevel(preferences.quality));
        }
        elements.game.style.setProperty('--hud-scale', preferences.hudScale);
        elements.game.dataset.reducedMotion = preferences.reducedMotion;
        navigationHud?.glyphs(gamepad?.using);
        navigationHud?.invalidate();
        if (key === 'bindings') onboarding?.invalidate();
      },
    });
    // First-run tips stay off on test pages (smokes drive the game themselves) unless ?tips=on asks for them.
    const tipsParam = params.get('tips');
    onboarding = mountOnboarding({
      parent: elements.game, bar: elements['hint-bar'], prompt: elements['vehicle-prompt'], preferences,
      pause: pauseGameplay, gamepad: () => Boolean(gamepad?.using),
      tips: tipsParam === 'on' || (!test && tipsParam !== 'off'),
    });
    elements.game.style.setProperty('--hud-scale', preferences.hudScale);
    elements.game.dataset.reducedMotion = preferences.reducedMotion;
    // Both need the economy (arrests, the wallet's shops): a real city built with ?buildings=off has none.
    if (economy) missions = mountMissions({
      parent: elements.game, city, scene, vehicles, combat, life, economy, wallet, navigation, host,
      clock: timeWeather, subtitles: () => preferences.subtitles,
      openMap: () => navigationHud.menu.toggle(),
      pause: pauseGameplay,
      sideJobActive: () => activities?.active,
      appearance: playerLook,
    });
    if (economy) activities = mountActivities({
      parent: elements.game, scene, physics: physics.adapter, courses, progress: activityProgress, vehicles,
      combat, life, economy, wallet, host, navigation, missionActive: () => missions.active,
      key: () => keyLabel(preferences.bindings.KeyJ ?? 'KeyJ'),
    });
    transit = mountTransit({ data: real ? city.transitData : undefined, parent: elements.game, scene, life, vehicles, player, pedestrians: combat.pedestrians, wallet, input, host, navigation, timeWeather,
      message: vehicleMessage, tier: QUALITY_NAMES[level], test: Boolean(test), camera, beams, curb: city.grid?.curb ?? 0.16,
      pavement: city.grid?.sidewalk ?? 0 });
    const activityMarks = scene.getObjectByName('City activities');
    if (activityMarks) nearRoots.push(activityMarks);
    navigationHud.glyphs(false);
    gamepad = createGamepad({
      signal: events.signal,
      onChange(using) {
        navigationHud.glyphs(using);
        elements.entry.hidden = Boolean(using || input.locked || pausedAt !== undefined);
        if (using) combat.unlock();
        dirty = true;
        wake();
      },
      onAction: action,
      onInput: input.updateGamepad,
      onPause() {
        if (captureViewer) captureViewer.close();
        else if (!openingCapture) navigationHud.menu.toggle();
      },
      onMenu: controls => navigationHud.menu.gamepad(controls),
    });
    // R4-5: the worker built these while the rest booted; the stream draws them from the first frame on.
    await bootStage('near tiles', () => nearTiles);
    await bootStage('host', () => host.load({ id: 'city', quality: QUALITY_NAMES, init(ctx) { setTier(ctx.quality); }, setQuality: setTier }));
    await timeWeather.attachHost(host);
    // The facade program links in the background (plain stand-ins draw meanwhile): it was the first frame's longest wait.
    // `?facadeLink=early|late|off` (test pages) picks when it starts, for boot A/B runs; `off` links it with the scene.
    // `late` (the default) swaps the stand-ins in now and starts the link after the first frames: started here, the link
    // filled the driver's compile threads and the warm-ups below waited behind it.
    const facadeLink = test ? params.get('facadeLink') ?? 'late' : 'late';
    let startFacadeLink;
    const facadeStart = facadeLink === 'late' ? new Promise(resolve => { startFacadeLink = resolve; }) : undefined;
    if (facadeLink !== 'off') facadesLinked = deferFacadePrograms(renderer, scene, camera, facadeStart);
    facadesLinked.then(() => { facadesDone = true; });
    // Rain and snow programs compile here, with the city's, so the first storm never links a shader mid-frame (A7g).
    await bootStage('weather prewarm', () => timeWeather.prewarm(renderer, camera));
    // R4-3: the water programs and the city tiles' programs link at the same time (each stage waits for its own links).
    const waterWarm = bootStage('water prewarm', () => water?.prewarm());
    waterWarm.catch(() => {});
    if (farField) await bootStage('far field', async () => { await farField.ready; farTiles = -1; });
    // R4-5: a mounted tile outside the first frame's reach was not in the scene for the facade swap above; it takes the stand-in too.
    if (cityView.builds && !facadesDone) for (const root of cityView.warmRoots) if (!root.parent) standInFacades(root, facadesLinked);
    await bootStage('city tiles', () => warmCityTiles(renderer, scene, camera,
      [...cityView.warmRoots, ...(buildings?.warmRoots ?? []), ...(farField ? [farField.root] : [])], events.signal));
    await waterWarm;
    economy?.publishLocations();
    buildings?.publishLocations();
    businesses?.publishLocations();
    window.addEventListener('resize', resize, { signal: events.signal });
    // The activation warm-up (shader links and buffer uploads, each a main-thread stall of 50-150 ms) runs behind the loading
    // screen: the entry button waits for it. A test page keeps its immediate button unless ?activationGate=on.
    const warmsUp = !test || params.get('activationWarmup') !== 'off';
    const gateEntry = warmsUp && (test ? params.get('activationGate') === 'on' : params.get('activationGate') !== 'off');
    const openEntry = () => {
      elements.capture.textContent = 'Click to look around';
      elements.capture.disabled = false;
      if (loadingGate) {
        loadingGate = false;
        dirty = true;
        wake();
      }
    };
    // R4-3: the tiles outside the first frame (R4-5) are prepared once the entry button is open, not while the loading screen waits:
    // their uploads and links shared the main thread and the GPU process with the warm-up (17 s of it at the gate).
    if (!gateEntry) tilesMayPrepare();
    if (gateEntry) {
      elements.capture.textContent = 'Preparing graphics…';
      loadingGate = gateFrameMs > 0;
    }
    else openEntry();
    if (test) {
      const { createTestScenarios } = await import('./scenarios.js');
      const scenarios = createTestScenarios({ hooks: test, city, physics: physics.adapter, collision: physics.layout, player, vehicles, combat, life, props,
        wake: () => { dirty = true; wake(); },
        vehicleMessage, message: () => elements['vehicle-message'].textContent });
      scenarios.api.capture = () => ({ recording: recording.metrics(), viewer: captureViewer?.inspect(), steps, time: recordingTime ?? gameTime() });
      scenarios.api.social = { stats: () => social?.stats(), debug: () => social?.debug(), act: code => social?.action(code),
        converse: (id, other) => social?.converse(id, other) };
      if (telemetry) scenarios.api.cityLoop = {
        start() {
          spectator = { since: performance.now(), focus: null };
          player.setInputEnabled(false);
          player.setSeated(true);
          input.clear();
          elements.entry.hidden = true;
          wake();
        },
        focus(pos) {
          spectator.focus = pos?.every(Number.isFinite) ? pos : null;
          wake();
        },
        drain: telemetry.drain,
      };
      window.__opencityTest = scenarios.api;
      scenarios.api.animals = { debug: () => animals?.debug(), act: code => animals?.action(code) ?? false,
        place: options => animals.place(options), clear: options => animals.clear(options),
        birds: () => animals?.birdsDebug(), placeFlock: options => animals.placeFlock(options), birdSites: () => animals?.birds.sites(), catSpots: () => animals?.catSpots() ?? [], perchCat: key => animals.perchCat(key),
        floorAt: (x, z) => animals?.birds.floor(x, z) ?? 0, cars: () => (animals?.cars ?? []).map(car => car.position) };
      if (transit) scenarios.api.transit = { ...transit.test, debug: transit.debug, stats: transit.stats, core: transit.core, action: code => transit.action(code, false) };
      scenarios.api.buildings = buildings && { ...buildings.test, stats: () => buildings.stats() };
      // R7-4: facade atlas and tier state (null with ?facades=off)
      scenarios.api.facades = cityView.facades && { stats: () => cityView.facades.stats(), ready: () => cityView.facadesReady };
      // R4-1: far-field state (null with ?farField=off)
      scenarios.api.farField = farField && { stats: () => ({ ...farField.stats(), aerial: farField.uniforms.farAerial.value.x,
        fog: [scene.fog.near, scene.fog.far], cameraFar: camera.far, nearTiles: cityView.shownTiles.size }), ready: () => farField.ready };
      if (activities) scenarios.api.activities = () => ({ ...activities.inspect(), courses,
        cameraCue: Boolean(!preferences.reducedMotion && activities.cue(gameTime(), level)) });
      // C15: hold gameplay still (the pause path, without a menu or pointer capture), so a capture shows one moment
      scenarios.api.holdStill = on => pauseGameplay(Boolean(on), false);
      window.__opencityTest.setEnvironment = ({ hour, weather }) => {
        timeWeather.setHour(hour);
        if (weather) timeWeather.setWeather(weather, { immediate: true });
        dirty = true;
        wake();
      };
      scenarios.api.missionFixture = {
        wreck() {
          const id = missions.inspect().vehicle;
          if (!id) throw new Error('No mission vehicle to wreck');
          vehicles.wreck(id, vehicles.combatCar(id).position);
          wake();
        },
        clearWanted() { life.clearWanted(); wake(); },
      };
      scenarios.api.moneyFixture = {
        person: test.placeWalletPerson,
        grantWeapon(id) {
          if (!combat.shop.grantWeapon(id)) return;
          const profile = combat.arsenal.profile(id);
          if (profile.firearm) combat.inventory.receive({ weapon: id, rounds: profile.capacity * 2 });
          else if (profile.throwable) combat.arsenal.receive(id, 2);
        },
        funds: () => ({ cash: wallet.cash, bank: wallet.bank }),
        grantCash: wallet.credit,
        owned: () => vehicles.ownedId ?? null,
        hurt: amount => test.combat.hitPlayer(amount, 'shot'),
        wanted: (stars, origin) => test.life.wanted(stars, origin),
        wreck: id => vehicles.wreck(id, vehicles.combatCar(id).position),
        damageCar(id) {
          const point = vehicles.combatCar(id).position;
          vehicles.damage(id, { point, localPoint: [0, .8, 2.2], normal: [0, 0, 1] }, .47);
          vehicles.damage(id, { surface: 'tire', wheel: 'FL', point }, 0, { tireDamage: 1 });
        },
        arrestOfficer({ position, seedHeat = true } = {}) {
          if (seedHeat) test.life.wanted(1);
          const { x, y, z } = vehicles.target;
          const officer = combat.pedestrians.occupant(position ?? [x + 1.4, y, z], life.time, 'officer', [x, y, z]);
          wake();
          return officer;
        },
        stageRespray() {
          const zone = economy.getBlips().find(blip => blip.kind === 'respray');
          const origin = city.spawns.sidewalks[0];
          player.teleport(origin);
          const car = scenarios.api.spawnCar([zone.x, 0.1, zone.z]);
          scenarios.api.approachSeat(car, 'driver');
          vehicles.toggle();
          if (vehicles.current?.id !== car) throw new Error('Could not enter the respray fixture car');
          // Between the respray's shrunken search circle and the full one; both scale with city.policeScale (the real world's 2.2).
          test.life.wanted(1, { x: zone.x + 29 * (city.policeScale ?? 1), y: .16, z: zone.z });
          wake();
        },
      };
      const updateCamera = orbit.update;
      orbit.update = (position, yaw, pitch, dt, drive, aiming, framing, ...view) => {
        if (spectator) {
          const time = (performance.now() - spectator.since) / 1000;
          const angle = time * 0.12;
          const [x, y, z] = spectator.focus ?? [
            position.x + 22 * Math.sin(time / 19), 2, position.z + 22 * Math.cos(time / 23),
          ];
          const radius = spectator.focus ? 10 : 30;
          camera.position.set(x + radius * Math.cos(angle), y + radius * 0.75, z + radius * Math.sin(angle));
          camera.lookAt(x, y, z);
          return;
        }
        if (scenarios.updateBenchmarkCamera(camera)) return;
        if (aiming && scenarios.trackAim()) {
          yaw = player.viewYaw;
          pitch = player.viewPitch - combat.recoil;
        }
        updateCamera(position, yaw, pitch, dt, drive, aiming, framing, ...view);
      };
      onFrame = now => {
        const previous = renders;
        const forceRender = Boolean(spectator) || scenarios.benchmarkRendersContinuously;
        frame(now, forceRender);
        if (forceRender) wake();
        if (renders !== previous) scenarios.recordFrame(now);
      };
    }
    if (params.get('debug') === '1') {
      const streaming = () => ({ view: cityView.streaming, physics: physics.streaming, build: cityView.builds });
      window.__opencity = {
        // Browser checks that need the render state (occlusion of a seated driver, screenshots from a chosen camera).
        scene, camera, THREE, weather: timeWeather, matrixStats,
        player: { getPose: player.getPose, setInputEnabled: player.setInputEnabled, teleport: player.teleport, setView: player.setView,
          // W1 captures (scripts/w1-weapon-captures.mjs): the weapon-pose layer and the character rig
          get weapon() { return player.weapon; }, get weaponReady() { return player.weaponReady; },
          get character() { return player.character; } },
        on: host.on,
        world: world.inspect,
        life: { getState: life.debug, spawnStopped: life.spawnStopped, trafficProbe: life.trafficProbe, signalProbe: life.signalProbe },
        economy: economy && { get cash() { return wallet.cash; }, getBlips: economy.getBlips },
        wardrobe: playerLook && { capture: () => playerLook.capture(), worn: () => ({ ...playerLook.wardrobe.worn }),
          hidden: () => [...playerLook.wardrobe.hidden], wetness: () => playerLook.wardrobe.wetness },
        missions: missions?.inspect,
        animals: () => animals?.debug(),
        // C15: the water debug API; `programs` names every linked program (the smoke reports any that link in play)
        water: water && { inspect: water.inspect, world: water.world,
          programs: () => renderer.info.programs.map(p => p.name) },
        // Every linked program by name and cache key (the leak check names the programs a tier switch added, and what in the key
        // differs from the program of that name it already had).
        programs: () => renderer.info.programs.map(p => ({ id: p.id, name: p.name, key: p.cacheKey, used: p.usedTimes })),
        // The ids of the programs a material holds (three keeps one per cache key it has been drawn with, until it is disposed).
        programsOf: material => [...(renderer.properties.get(material).programs?.values() ?? [])].map(program => program.id),
        getFrameCount: () => renders,
        getStreaming: streaming,
        waitForActivation: () => Promise.all([activationReady, facadesLinked]),
        getDriveState: () => ({ car: vehicles.current, impacts: vehicles.impacts, steps }),
        // The street-parking plan within `radius` of x, z: the occupied slots whose car is not built yet (past the parking radius),
        // { slot, modelId, position, yaw }. A car stands there as soon as the player comes near, so a planned run must avoid it.
        parkedPlan: (x, z, radius) => vehicles.parking.farSlots({ x, z }, 0, radius),
        navigation: { metrics: navigationHud.metrics, route: () => navigation.points, waypoint: () => navigation.waypoint },
        combat: { getState: combat.stats, aimAt: combat.aimAt, audioStats: combat.audioStats, rigRoots: () => combat.pedestrians.rigRoots,
          gunshot: combat.gunshot, resetAudioPeak: combat.resetAudioPeak, grantWeapon: id => combat.shop.grantWeapon(id),
          get aiming() { return combat.aiming; }, get aimPoint() { return combat.aimPoint; }, get reloading() { return combat.reloading; } },
        getState() {
          const materials = new Set();
          scene.traverse(object => {
            if (Array.isArray(object.material)) object.material.forEach(material => materials.add(material));
            else if (object.material) materials.add(object.material);
          });
          return {
            seed: city.seed, quality: QUALITY_NAMES[level], frames: renders, steps, fps,
            player: player.getPose(), bodies: physics.adapter.bodyCount, staticBodies: physics.staticBodies,
            vehicles: vehicles.debug(),
            combat: combat.stats(),
            traffic: life.debug(), simulation: scheduler.stats(),
            memory: { ...renderer.info.memory, materials: materials.size, programs: renderer.info.programs?.length },
            ...frameDraw, shadowDraw, visibleChunks: cityView.visibleChunks,
            streaming: streaming(),
            camera: { position: camera.position.toArray(), distance: orbit.distance, obstructed: orbit.obstructed,
              sweeps: orbit.sweeps, fov: camera.fov, vehicleYaw: vehicleOrbit.yaw, vehiclePitch: vehicleOrbit.pitch },
            pointerLocked: document.pointerLockElement === renderer.domElement,
            wake: wakeReasons,
          };
        },
      };
    }
    if (perfRequested) await setPerf();
    window.addEventListener('keydown', event => {
      if (event.code !== 'KeyP' || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      perfRequested = !perfRequested;
      setPerf().catch(console.error);
    }, { signal: events.signal });
    starting = false;
    wake();
    // Impostor bakes (far cars and people) wait for the first frames: they used to land before them and delay them by
    // seconds. They start after the third frame has been drawn, one at a time.
    const firstFrames = new Promise(resolve => {
      const since = performance.now();
      // (An idle page that draws on demand may not reach three frames: five seconds also do.)
      const check = () => (events.signal.aborted || renders > 2 || performance.now() - since > 5000 ? resolve() : requestAnimationFrame(check));
      requestAnimationFrame(check);
    }).then(() => {
      startFacadeLink?.();
      if (events.signal.aborted) return;
      vehicles.releaseBakes?.();
      combat.pedestrians.releaseBakes?.();
    });
    const damageLater = gateEntry && params.get('damageWarm') !== 'gate';
    if (warmsUp) {
      // The first game frame takes priority over speculative model loads and uploads.
      activationReady = firstFrames
        .then(() => {
          events.signal.throwIfAborted();
          // the people's rig levels come one rig a slice, each built as its turn comes (warmLevels)
          const actorRoots = (function* () {
            yield* combat.pedestrians.warmRoots;
            yield* combat.pedestrians.warmLevels();
            yield* life.warmRoots;
            yield* props?.warmRoots ?? [];
          })();
          return warmActivation(renderer, scene, camera, actorRoots,
            vehicles.warmRoots(QUALITY_NAMES[level], events.signal, gateEntry ? { retain: true, phase: damageLater ? 'base' : 'all' } : undefined), combat.warmGore,
            events.signal, { gated: gateEntry, parallel: gateEntry });
        }).catch(error => {
          if (!events.signal.aborted) console.error(error);
        });
      // R4-3: the loading screen holds for what every car needs; the scratch and cracked-glass variants (only a crash needs them) warm
      // gently once play has started, one root at a time, as the whole warm-up did before the gate.
      if (damageLater) activationReady.then(() => {
        if (events.signal.aborted) return;
        return warmActivation(renderer, scene, camera, [], vehicles.warmRoots(QUALITY_NAMES[level], events.signal, { phase: 'damage' }),
          () => {}, events.signal);
      }).catch(error => {
        if (!events.signal.aborted) console.error(error);
      });
      if (gateEntry) {
        // Never hold the player: after 90 s the button opens and the warm-up carries on in the background, as before.
        Promise.race([activationReady, new Promise(resolve => setTimeout(resolve, 90_000))]).then(() => {
          if (!events.signal.aborted) openEntry();
          tilesMayPrepare();
        });
      }
    }
  } catch (error) {
    if (events.signal.aborted) return;
    events.abort();
    dispose();
    throw error;
  }
}

start().catch(error => {
  console.error(error);
  elements.capture.textContent = 'OpenCity failed to load';
  showMessage(error.message);
});
