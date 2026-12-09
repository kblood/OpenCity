// C15: the city's water at runtime. The GameSystems water world (vendor/extensions/water) built from city.water
// (water/layout.js), bound to the weather and the physics; the surface, the beds, splashes and the underwater view; cars
// that float, flood, sink and stall; the player's swimming (swim-player.js). Reference: docs/C15_WATER_NOTES.md.
//
//   beforeStep(dt)   every fixed physics step, before the physics steps: the world's clock and the cars' buoyancy
//   tick(now)        every frame, after the physics: water damage the steps queued, the world's clock while nothing
//                    simulates; true when the water wants a frame drawn
//   render(dt)       in render, after the camera and the game's lighting and fog: surface LODs, underwater fog and tint
//   setTier, prewarm, inspect (window.__opencity.water.inspect in debug builds), dispose
import * as THREE from 'three';
import { boxPoints, createFlooding, createWaterWorld } from '../../vendor/extensions/water/index.js';
import { createWaterVisuals } from '../../vendor/extensions/water/three-layer.js';
import { createSwimController } from './swim-player.js';

const TIER = { minimal: 'minimal', low: 'low', medium: 'mid', high: 'high' };
// Redraw rate while the water is in view and nothing else draws (the waves move): none on minimal (it moves when the
// game draws anyway), a slow rate on low.
const IDLE_HZ = { minimal: 0, low: 15, mid: 24, high: 30 };
const VIEW_RANGE = { minimal: 60, low: 95, mid: 140, high: 210 };
const SCAN_STEPS = 12;           // fixed steps between scans for cars that reached a body (0.1 s at 120 Hz)
const CAR_POINTS = [2, 2, 4];    // buoyancy samples per car (16)
const CAR_SOLID = 0.35;          // m^3 of the car that never floods (tyres, sealed sills, the engine block's air)
const CAR_FILL_S = 16;           // seconds to flood with the inlets a metre under
const WATER_DAMAGE = 0.18;       // body damage at the engine when the intake swallows water

/** Vertex colours: one colour, or two split along z (a park bed's lawn bank is the bed material's `bank`, per pixel). */
function bedColors(geometry, color, split) {
  const pos = geometry.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const a = new THREE.Color(Array.isArray(color) ? color[0] : color), b = new THREE.Color(Array.isArray(color) ? color[1] : color);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const t = Array.isArray(color) ? THREE.MathUtils.smoothstep(pos.getZ(i), split - 6, split + 6) : 0;
    c.copy(a).lerp(b, t);
    c.toArray(colors, i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

export function createCityWater({ city, scene, camera, renderer, adapter, emit, tier = 'medium', timeWeather = null, sun = null, vehicles = null }) {
  const layout = city.water;
  if (!layout) return null;
  let quality = TIER[tier] ?? 'mid';
  const world = createWaterWorld({ seed: (city.seed ?? 1704) ^ 0xc15, quality, emit, bodies: layout.bodies, shelter: layout.shelter,
    obstacles: layout.obstacles ?? [] });
  // Wind drives the sea state, rain the ripples (the GameSystems weather system behind time-weather.js).
  if (timeWeather?.system) world.bindWeather(timeWeather.system);
  world.settle();
  const buoyancy = world.attachPhysics(adapter);
  // Each style's bed colour (the first bed drawn for it; the bay's is its sand), so the tiers without refraction tint
  // the bed seen through the water the way the refracting tiers do.
  const looks = {};
  for (const bed of layout.beds) {
    const style = world.body(bed.body).style;
    looks[style] ??= { bed: Array.isArray(bed.color) ? bed.color[0] : bed.color };
  }
  const visuals = createWaterVisuals({ THREE, scene, camera, renderer, world, looks });

  // Beds: one mesh per layout rectangle, one material per still level (the sea and canal share one).
  const bedMaterials = new Map();
  const bedMeshes = [];
  for (const bed of layout.beds) {
    const body = world.body(bed.body);
    const key = `${body.level}|${body.style}`;
    if (!bedMaterials.has(key)) {
      const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0, name: `Water bed (${body.style})` });
      // a park pond's or fen's murky water: the bed takes its tint within a metre and little sunlight pattern reaches it
      const murky = body.style === 'pond' || body.style === 'swamp';
      visuals.beds.apply(material, { level: body.level, tint: body.kind === 'pool' ? 0.12 : murky ? 0.5 : 0.35,
        wetBand: body.kind === 'sea' ? 0.55 : body.kind === 'lake' ? 0.06 : 0.2,
        waterTint: body.kind === 'pool' ? '#bfe8ee' : murky ? '#a3a46c' : '#7fb2a8',
        swell: body.exposure, bank: bed.bank ?? null, wetDarken: bed.bank ? 0.8 : 0.58,
        caustics: body.style === 'pond' ? 0.3 : body.style === 'swamp' ? 0.1 : 1, tintDepth: murky ? 1.1 : 3 });
      bedMaterials.set(key, material);
    }
    const geometry = bedColors(visuals.bedGeometry({ body: bed.body, min: bed.min, max: bed.max, step: bed.step }), bed.color, bed.split);
    const mesh = new THREE.Mesh(geometry, bedMaterials.get(key));
    mesh.name = `Water bed ${bed.body}`;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    scene.add(mesh);
    bedMeshes.push(mesh);
  }

  // Cars: buoyancy points over the chassis box, a flooding model each, scanned in every SCAN_STEPS steps.
  const wet = new Map();   // id -> { handle, points, flood, model, result, stalled, wakeClock, depthBelowSurface }
  let steps = 0, stepsSinceTick = 0, lastTick, lastDraw = -Infinity, unsettled = 0;
  const intakeWorld = [0, 0, 0], inletWorld = [0, 0, 0];
  const pose = { position: [0, 0, 0], quaternion: [0, 0, 0, 1] };
  const rotate = (q, v, out) => {
    const [x, y, z, w] = q, [vx, vy, vz] = v;
    const ix = w * vx + y * vz - z * vy, iy = w * vy + z * vx - x * vz, iz = w * vz + x * vy - y * vx, iw = -x * vx - y * vy - z * vz;
    out[0] = ix * w + iw * -x + iy * -z - iz * -y + pose.position[0];
    out[1] = iy * w + iw * -y + iz * -x - ix * -z + pose.position[1];
    out[2] = iz * w + iw * -z + ix * -y - iy * -x + pose.position[2];
    return out;
  };

  function carEntry(id, handle, dynamics) {
    const { centerM, chassisSizeM, chassisOffsetM, massKg } = dynamics;
    const offset = chassisOffsetM.map((v, i) => v - centerM[i]);
    const half = chassisSizeM.map(v => v / 2);
    // The cabin and boot hold air; the box is not all air (engine, seats, panels): about 40 % of it.
    const air = Math.max(0.5, chassisSizeM[0] * chassisSizeM[1] * chassisSizeM[2] * 0.4 - CAR_SOLID);
    const entry = {
      handle, mass: massKg, points: boxPoints(half, CAR_POINTS, offset), result: null, stalled: false, wakeClock: 0, rest: 0, settled: false, damaged: false, stallChecked: false,
      depthBelowSurface: -Infinity,
      // door seals: a hand above the chassis floor; the intake: behind the grille, a little over the bumper
      inlet: [0, offset[1] - half[1] + 0.3, 0],
      intake: [0, 0.7 - centerM[1], offset[2] + half[2] * 0.82],
      flood: createFlooding({ id, airVolume: air, solidVolume: CAR_SOLID, fillS: CAR_FILL_S, drainS: 90, emit: (name, detail) => {
        if (name === 'water:intake') intakeFlooded(id);
        if (name === 'water:drained' && wet.has(id)) wet.get(id).damaged = false;
        emit(name, detail);
      } }),
    };
    return entry;
  }

  const pendingDamage = [];
  function intakeFlooded(id) {
    const entry = wet.get(id);
    if (!entry || entry.damaged) return;
    entry.damaged = true;   // once per soaking: the intake bobbing in and out of a wave is one event
    adapter.pose(entry.handle, pose);
    rotate(pose.quaternion, entry.intake, intakeWorld);
    // Applied after the step (tick): the vehicle dynamics runs this fixed step inside its own and refuses damage then.
    pendingDamage.push({ id, amount: WATER_DAMAGE, cause: 'water', hit: { point: intakeWorld.slice(), localPoint: entry.intake.slice() } });
  }

  function scanCars() {
    if (!vehicles?.forEachBody) return;
    const seen = new Set();
    vehicles.forEachBody((id, handle, dynamics) => {
      adapter.pose(handle, pose);
      const [x, y, z] = pose.position;
      const body = world.bodyAt(x, z);
      if (!body || y > body.level + 3) {
        // out of the water: keep it a while (it may drain), forget it once dry
        const entry = wet.get(id);
        if (entry && entry.flood.flooded === 0 && !(entry.result?.wet > 0)) { wet.delete(id); buoyancy.forget(id); }
        else if (entry) seen.add(id);
        return;
      }
      seen.add(id);
      const entry = wet.get(id);
      if (!entry || entry.handle !== handle) wet.set(id, carEntry(id, handle, dynamics));
    });
    for (const id of wet.keys()) if (!seen.has(id)) { wet.delete(id); buoyancy.forget(id); }
  }

  function stepCars(dt) {
    unsettled = 0;
    for (const [id, entry] of wet) {
      const { flood } = entry;
      // A car at rest on the bed (flooded, or standing in the shallows) stops taking forces so the physics can sleep;
      // anything that moves it again wakes it.
      const { linear, angular } = adapter.velocity(entry.handle);
      const motion = Math.hypot(linear[0], linear[1], linear[2]) + 0.5 * Math.hypot(angular[0], angular[1], angular[2]);
      const grounded = flood.flooded > 0.95 || (entry.result?.submerged ?? 1) < 0.35;
      entry.rest = grounded && motion < 0.05 ? entry.rest + dt : 0;
      if (entry.settled && motion > 0.3) entry.settled = false;
      else if (!entry.settled && entry.rest > 3) entry.settled = true;
      if (entry.settled) continue;
      unsettled++;
      const result = buoyancy.applyPoints(entry.handle, entry.points, {
        volumePerPoint: flood.volume / entry.points.length, mass: entry.mass, dt, id, linearDrag: 0.9, quadraticDrag: 0.6, angularDrag: 0.8,
      });
      entry.result = result;
      adapter.pose(entry.handle, pose);
      rotate(pose.quaternion, entry.inlet, inletWorld);
      rotate(pose.quaternion, entry.intake, intakeWorld);
      const surface = Number.isFinite(result.surface) ? result.surface : world.getSurfaceHeight(pose.position[0], pose.position[2]);
      const has = Number.isFinite(surface);
      entry.depthBelowSurface = has ? surface - pose.position[1] : -Infinity;
      flood.step(dt, { inlet: has ? surface - inletWorld[1] : 0, intake: has ? surface - intakeWorld[1] : 0 });
      if (flood.intakeUnder) {
        // stalled, and kept stalled (a restart with the intake under fails again); checked a few times a second
        entry.stalled = true;
        if (steps % 15 === 0 || !entry.stallChecked) vehicles?.stall?.(id);
        entry.stallChecked = true;
      }
      // a moving hull draws a wake
      if (result.wet > 0) {
        entry.wakeClock += dt;
        const velocity = adapter.velocity(entry.handle).linear;
        const speed = Math.hypot(velocity[0], velocity[2]);
        if (speed > 0.8 && entry.wakeClock > 0.3) {
          entry.wakeClock = 0;
          world.disturb({ x: pose.position[0], z: pose.position[2], radius: 1.6, strength: Math.min(1.5, speed * 0.25), velocity: [velocity[0], velocity[2]], kind: 'wake' });
        }
      }
    }
  }

  const swim = createSwimController({ world, adapter, emit, ladders: layout.ladders ?? [] });
  let rain;   // the weather's precipitation group (time-weather.js), hidden while the camera is under water

  function visibleFrom(position) {
    // Cheap: the nearest point of any body's bounds within the tier's range of the camera.
    const range = VIEW_RANGE[quality];
    for (const body of world.bodies) {
      const [x0, z0, x1, z1] = body.shape.bounds;
      const dx = Math.max(x0 - position.x, 0, position.x - x1), dz = Math.max(z0 - position.z, 0, position.z - z1);
      if (dx * dx + dz * dz < range * range) return true;
    }
    return false;
  }
  let inView = false;
  const sunColor = new THREE.Color();

  const api = {
    world, visuals, swim,
    get buoyancy() { return buoyancy; },
    /** Fixed step (in the game's stepWorld, before the physics step). */
    beforeStep(dt) {
      world.step(dt);
      steps++; stepsSinceTick++;
      if (steps % SCAN_STEPS === 0) scanCars();
      if (wet.size) stepCars(dt);
      else unsettled = 0;
    },
    /** True while the water needs the physics to keep stepping (a car or the swimmer in it). */
    get active() { return unsettled > 0 || swim.active; },
    /** Every frame. Advances the clock when no fixed step did; returns true when the water wants a redraw. */
    tick(now) {
      const dt = lastTick === undefined ? 0 : Math.min(0.25, Math.max(0, (now - lastTick) / 1000));
      lastTick = now;
      if (pendingDamage.length) vehicles?.damageBodies?.(pendingDamage.splice(0));
      if (!stepsSinceTick && dt > 0) world.step(dt);
      stepsSinceTick = 0;
      inView = visibleFrom(camera.position);
      const hz = inView ? IDLE_HZ[quality] : 0;
      return hz > 0 && now - lastDraw >= 1000 / hz - 2;
    },
    /** Redraws per second the water wants while idle (0: none). */
    get idleHz() { return inView ? IDLE_HZ[quality] : 0; },
    /** In render: after the camera moved and after the game's lighting and fog for the frame. */
    render(dt, now) {
      lastDraw = now;
      const strength = sun ? sun.intensity / (timeWeather?.sunNoon ?? 2.5) : 1;
      if (sun) sunColor.copy(sun.color).multiplyScalar(Math.max(0.04, strength));
      visuals.setLighting({ sunDirection: timeWeather?.direction, sunColor: sun ? sunColor : undefined, sunStrength: strength,
        sky: scene.background?.isColor ? scene.background : undefined, horizon: scene.fog?.color });
      // a pond's or fen's lawn bank darkens in the rain with the lawn round it (the weather's wet-surface hook)
      const wx = timeWeather?.wet?.uniforms;
      if (wx) visuals.beds.setRainWetness(wx.uWxWet.value * wx.uWxMode.value.x);
      // the chase camera never straddles the surface (half sky, half underwater fog): it keeps 0.3 m clear, on the
      // diver's side while diving and above a swimmer at the surface
      const mode = swim.mode;
      visuals.keepCameraClear(camera, 0.3, mode === 'diving' || mode === 'drowning' ? -1 : swim.swimming ? 1 : 0);
      visuals.update(dt, camera);
      visuals.applyFog(scene.fog);
      // no rain falls under water (the weather shows it again on its next update)
      if (rain === undefined) rain = scene.getObjectByName('Weather precipitation') ?? null;
      if (rain && visuals.underwater) rain.visible = false;
    },
    setLighting(options) { visuals.setLighting(options); },
    setTier(name) {
      quality = TIER[name] ?? 'mid';
      world.setQuality(quality);
      visuals.setQuality(quality);
    },
    /** Compiles every water program (loading, with the city's). */
    prewarm: () => visuals.prewarm(renderer, camera),
    get underwater() { return visuals.underwater; },
    inspect() {
      const p = camera.position;
      const vehiclesOut = {};
      for (const [id, entry] of wet) {
        const r = entry.result;
        vehiclesOut[id] = { submerged: r?.submerged ?? 0, buoyancy: r?.buoyancy ?? 0, wet: r?.wet ?? 0, flooded: entry.flood.flooded,
          volume: entry.flood.volume, stalled: entry.stalled, settled: entry.settled, intakeUnder: entry.flood.intakeUnder, depthBelowSurface: entry.depthBelowSurface };
      }
      return {
        tier: quality, time: world.time, bodies: world.bodies.map(b => b.id), seaState: { hs: world.seaState.hs, wind: world.wind, rain: world.rain },
        camera: { underwater: visuals.underwater, depth: visuals.cameraDepth, body: world.bodyAt(p.x, p.z)?.id ?? null },
        player: swim.inspect(), vehicles: vehiclesOut,
        surface: visuals.surface.stats(),
        disturbances: world.disturbances.length,
      };
    },
    /** Queries for other systems (boats lane, animals, props): the GameSystems water world API. */
    sampleSurface: (...args) => world.sampleSurface(...args),
    getSurfaceHeight: (x, z, t) => world.getSurfaceHeight(x, z, t),
    getDepth: (x, z) => world.getDepth(x, z),
    bodyAt: (x, z) => world.bodyAt(x, z),
    dispose() {
      visuals.dispose();
      for (const mesh of bedMeshes) { mesh.removeFromParent(); mesh.geometry.dispose(); }
      for (const material of bedMaterials.values()) material.dispose();
      swim.dispose();
      world.dispose();
    },
  };
  return api;
}
