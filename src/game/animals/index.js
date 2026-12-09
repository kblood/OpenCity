// C14 animals: real-world cats and dogs in the city (docs/C14_ANIMALS_NOTES.md).
//
// Behaviour is GameSystems' fauna extension (vendored): perception, fear / trust / curiosity, the calm-approach mechanic,
// flight from people, cars and gunfire, hits. Bodies are creature-kit real-species individuals baked to GLBs by
// tools/animals-bake.mjs (public/animal-assets). This module streams a tier-sized population round the player from the
// city's habitats (zones.js), draws each animal as a skinned mesh with three LOD levels and cue-driven clips, and turns
// the player's input into the fauna inputs: pace, footstep noise, kneeling (standing still near an animal), the context
// key (feed, then pet) and the cars and shots round them.
//
// C16 (docs/C16_ANIMALS_NOTES.md) adds the city birds (birds.js: instanced pigeon and gull flocks), dogs walked on a
// leash by some pedestrians (a sagging leash line from the walker's hand to the collar), cats sitting on Alderbank
// garden walls and doorsteps (fauna perch), the C16 tier budgets (MINIMAL: birds only) and the scare wiring: NPC gunfire,
// the player's shots, explosions and crashes reach birds and pets; a shot dog or cat bolts unharmed.
import * as THREE from 'three';
import { createLeashLines } from '../../vendor/extensions/fauna-view/index.js';
import { createCityBirds } from './birds.js';
import { C16_TIERS, catPerches, leashHand, unitHash, walksDog } from './sites.js';
import { FAUNA_BUDGETS, FAUNA_SPECIES, createFaunaSystem, planPopulation } from '../../vendor/extensions/fauna/index.js';
import { cityFaunaTerrain, cityFaunaZones } from './zones.js';
import { createAnimalModels } from './models.js';
import { ANIMAL_TIERS, carStrikes, clipFor, footNoise, lodLevel, offersFood, pickVariant, shotHits, sizeJitter, stepKneel, vocalCaption }
  from './logic.js';
import './animals.css';

const MEMORY_KEY = 'opencity.fauna.memory';
const SPECIES_WITH_MODELS = new Set(['cat', 'dog']);
const FADE = 0.28;
const PLAN_EVERY = 1.5; // s
const NO_POP_DISTANCE = 22; // m: an animal never appears or vanishes in view closer than this

function readMemory() {
  try { return JSON.parse(localStorage.getItem(MEMORY_KEY) ?? 'null') ?? undefined; } catch { return undefined; }
}
function writeMemory(memory) {
  try { localStorage.setItem(MEMORY_KEY, JSON.stringify(memory)); } catch { /* the session keeps it */ }
}

export function createAnimals({ scene, camera, city, host, player, vehicles, scheduler, parent, prepare, tier = 'MEDIUM',
  aiming = () => false, keyLabel = () => 'E', hints = () => true, captions = () => true, signal,
  baseURL = new URL('animal-assets/', document.baseURI) }) {
  const terrain = cityFaunaTerrain(city);
  const zones = cityFaunaZones(city, { available: SPECIES_WITH_MODELS })
    .map(zone => ({ ...zone, cx: (zone.min[0] + zone.max[0]) / 2, cz: (zone.min[1] + zone.max[1]) / 2 }));
  const zoneById = new Map(zones.map(zone => [zone.id, zone]));
  let config = ANIMAL_TIERS[tier] ?? ANIMAL_TIERS.MEDIUM;
  let c16 = C16_TIERS[tier] ?? C16_TIERS.MEDIUM;
  const perchSpots = catPerches(city).filter(spot => unitHash(`${city.seed}:${spot.key}:sits`) < 0.45);
  let carsNow = [];
  // birds and leashes share one group, prepared (programs linked) before anything is drawn (A7g)
  const faunaView = new THREE.Group();
  faunaView.name = 'fauna-view';
  scene.add(faunaView);
  const birds = createCityBirds({ scene: faunaView, camera, city, ground: terrain.ground, scheduler, tier, cars: () => carsNow,
    emit: (type, detail) => { host?.emit(type, detail); if (type === 'fauna:flush') birds.onFlush(detail); } });
  const leashes = createLeashLines({ THREE, parent: faunaView, capacity: 8 });
  prepare?.(faunaView).catch(error => { if (!signal?.aborted) console.warn('fauna-view prepare', error); });
  const leashList = [];
  const walkerScratch = [];
  const system = createFaunaSystem({ seed: city.seed, quality: config.fauna, emit: (type, detail) => onFauna(type, detail),
    ground: terrain.ground, blocked: terrain.blocked, memory: readMemory() });
  const models = createAnimalModels({ baseURL, prepare, signal });
  const alive = new Map(); // key -> { id, entry, view, scale, clip, actions, lod, hurtAt, roll }
  const loading = new Set();
  let planned = new Map(), planAt = -Infinity, planCenter = null, started = false, ready = false, failed = null;
  let kneel = { kneeling: false, still: 0 }, hudAt = 0, caption = null, captionUntil = 0, memoryAt = 0, time = 0;
  let lastTarget = null, frame = 0, visibleCount = 0, framed = false, stepped = false, leashCount = 0;
  const frustum = new THREE.Frustum(), viewMatrix = new THREE.Matrix4(), sphere = new THREE.Sphere();
  const playerPos = [0, 0, 0];

  // ---------------------------------------------------------------------------------------------------------- HUD
  const controls = parent.querySelector('.controls') ?? parent;
  const prompt = document.createElement('p');
  prompt.className = 'interaction-prompt animal-prompt';
  prompt.hidden = true;
  prompt.setAttribute('role', 'status');
  const keyElement = document.createElement('kbd');
  const textElement = document.createElement('span');
  const cueElement = document.createElement('span');
  cueElement.className = 'animal-cue';
  prompt.append(keyElement, textElement, cueElement);
  controls.insertBefore(prompt, controls.querySelector('#panel-prompt') ?? controls.firstChild);

  function showHud(target, onFoot) {
    const now = time;
    if (caption && now < captionUntil) {
      keyElement.hidden = true;
      textElement.textContent = caption;
      cueElement.textContent = '';
      prompt.hidden = false;
      return;
    }
    caption = null;
    if (!target || !onFoot || !hints()) { prompt.hidden = true; return; }
    const { hint, ready: canAct, species, cue } = target;
    keyElement.hidden = !canAct;
    keyElement.textContent = keyLabel();
    textElement.textContent = canAct ? ` ${hint.text}` : hint.text;
    const individual = alive.get(system.agent(target.id)?.key)?.entry;
    cueElement.textContent = ` · ${individual?.label?.replace(/^Cat \((.*)\)$/, '$1 cat') ?? species} · ${cue}`;
    prompt.hidden = false;
  }
  function say(text, seconds = 2.4) { caption = text; captionUntil = time + seconds; }

  // ------------------------------------------------------------------------------------------------- fauna events
  function onFauna(type, detail) {
    host?.emit(type, detail);
    if (type === 'fauna:vocal' && captions()) {
      const d = Math.hypot(detail.position[0] - playerPos[0], detail.position[2] - playerPos[2]);
      if (d < 14) say(vocalCaption(detail.species, detail.sound), detail.cue === 'calm' ? 2 : 1.6);
    }
  }

  // ------------------------------------------------------------------------------------------------- population
  function inView(x, y, z, radius = 1.2) {
    sphere.center.set(x, y + 0.3, z);
    sphere.radius = radius;
    return frustum.intersectsSphere(sphere);
  }

  function plan(px, pz) {
    const budget = FAUNA_BUDGETS[config.fauna];
    const radius = budget.simRadius;
    const near = zones.filter(zone => Math.hypot(zone.cx - px, zone.cz - pz) < radius + 25);
    const list = planPopulation({ zones: near, tier: config.fauna, seed: city.seed, center: [px, pz], radius });
    planned = new Map(list.filter(spawn => SPECIES_WITH_MODELS.has(spawn.species)).map(spawn => [spawn.key, spawn]));
    planCenter = [px, pz];
    planAt = time;
  }

  function spawnNow(key, spawn, model, extra = null) {
    if (alive.has(key) || signal?.aborted) return;
    const zone = zoneById.get(spawn.zone);
    if (zone && !system.zones.some(existing => existing.id === zone.id)) system.addZone(zone);
    const entry = model.entry;
    const scale = sizeJitter(key);
    const [x, z] = spawn.position;
    const agent = system.spawn({ species: spawn.species, position: [x, terrain.ground(x, z), z], zone: zone ? zone.id : null,
      key, seed: spawn.seed, stray: spawn.species === 'cat',
      clipSpeeds: { walk: entry.clips.walk.speed * scale, run: entry.clips.run.speed * scale }, ...(extra?.spawn ?? {}) });
    const view = models.instance(model);
    view.root.scale.setScalar(scale);
    view.root.name = `animal:${agent.id}`;
    view.root.visible = false;
    scene.add(view.root);
    const record = { id: agent.id, key, entry, view, scale, clip: null, lod: -1, hurtAt: null, roll: 0, accum: 0,
      size: entry.withers / 0.5 * scale, phase: (key.length * 0.37) % 1, ...(extra?.record ?? {}) };
    alive.set(key, record);
    setClip(record, clipFor(agent), 0);
    // stagger idle loops so neighbours do not breathe in step
    record.view.mixer.setTime(record.phase * 4);
  }

  function despawn(key) {
    const record = alive.get(key);
    if (!record) return;
    system.remove(record.id);
    record.view.mixer.stopAllAction();
    record.view.mixer.uncacheRoot(record.view.root);
    record.view.root.removeFromParent();
    for (const mesh of record.view.lods) mesh.skeleton.dispose();
    alive.delete(key);
  }

  function populate(px, pz, initial) {
    // the C16 pet budget, less the slots kept for walked dogs and perched cats
    const cap = Math.max(0, c16.pets - c16.leashed - c16.perched);
    let roaming = 0;
    for (const record of alive.values()) if (!record.walker && !record.perch && !record.released) roaming++;
    for (const key of loading) if (!key.startsWith('walk:') && !key.startsWith('perch:')) roaming++;
    for (const [key, spawn] of planned) {
      if (alive.has(key) || loading.has(key)) continue;
      if (roaming >= cap) break;
      const [x, z] = spawn.position;
      const d = Math.hypot(x - px, z - pz);
      if (!initial && d < NO_POP_DISTANCE && inView(x, terrain.ground(x, z), z)) continue;
      const variants = models.variants(spawn.species, tier);
      const entry = pickVariant(key, variants);
      if (!entry) continue;
      loading.add(key);
      roaming++;
      models.load(entry.id).then(model => {
        loading.delete(key);
        if (!planned.has(key)) return;
        spawnNow(key, spawn, model);
      }).catch(error => {
        loading.delete(key);
        if (!signal?.aborted) { failed = error; console.error(error); }
      });
    }
    // leave: no longer planned (the player moved on) or over the budget, only where nobody sees it go
    const excess = new Set(system.excess());
    for (const [key, record] of alive) {
      const agent = system.agent(record.id);
      if (!agent || agent.follow || record.walker || record.perch || record.released) continue;
      const d = Math.hypot(agent.x - px, agent.z - pz);
      const unplanned = !planned.has(key) || excess.has(record.id);
      if (unplanned && (d > config.draw || (d > NO_POP_DISTANCE && !inView(agent.x, agent.y, agent.z)))) despawn(key);
    }
  }

  /** Loads a model for a special animal (a walked dog, a perched cat) and spawns it with its extra options. */
  function spawnSpecial(key, species, position, extra) {
    const entry = pickVariant(key, models.variants(species, tier));
    if (!entry) return;
    loading.add(key);
    models.load(entry.id).then(model => {
      loading.delete(key);
      if (signal?.aborted || extra.stillWanted?.() === false) return;
      spawnNow(key, { species, zone: null, position: [position[0], position[2]], key, seed: null }, model, extra);
    }).catch(error => { loading.delete(key); if (!signal?.aborted) { failed = error; console.error(error); } });
  }

  const walkerValid = record => {
    const actor = record.walker;
    return Boolean(actor) && !actor.expired && !actor.agent.dead && (actor.generation ?? 0) === record.generation;
  };
  const byDistance = (px, pz) => (a, b) => Math.hypot(a.agent.position.x - px, a.agent.position.z - pz) - Math.hypot(b.agent.position.x - px, b.agent.position.z - pz);

  /** Dogs on a leash: some pedestrians (stable per person) walk one. Spawned while the walker is out of sight. */
  function walkDogs(px, pz) {
    let count = 0;
    const taken = new Set();
    for (const record of alive.values()) if (record.walker) { count++; taken.add(record.walker.id); }
    for (const key of loading) if (key.startsWith('walk:')) count++;
    if (count >= c16.leashed || !scheduler?.spatial) return;
    walkerScratch.length = 0;
    scheduler.spatial.query(px, pz, Math.min(c16.radius, 60), item => item.kind === 'pedestrian', walkerScratch);
    walkerScratch.sort(byDistance(px, pz));
    for (const actor of walkerScratch) {
      if (count >= c16.leashed) break;
      // only a walker the crowd draws (beyond its people cap a pedestrian is simulated unseen)
      if (taken.has(actor.id) || !actor.visible || actor.concealed || !walksDog(actor, city.seed)) continue;
      const generation = actor.generation ?? 0;
      const key = `walk:${actor.id}:${generation}`;
      if (loading.has(key) || alive.has(key)) continue;
      const p = actor.agent.position;
      const d = Math.hypot(p.x - px, p.z - pz);
      if (d < NO_POP_DISTANCE && inView(p.x, p.y ?? 0, p.z, 1.6)) continue;
      const anchor = [p.x, p.y ?? 0, p.z];
      const yaw = actor.yaw ?? 0;
      const at = [p.x - Math.sin(yaw) * 0.6 - Math.cos(yaw) * 0.6, 0, p.z - Math.cos(yaw) * 0.6 + Math.sin(yaw) * 0.6];
      count++;
      spawnSpecial(key, 'dog', at, {
        stillWanted: () => !actor.expired && !actor.agent.dead && (actor.generation ?? 0) === generation,
        spawn: { leash: { anchor: () => { const q = actor.agent.position; anchor[0] = q.x; anchor[1] = q.y ?? 0; anchor[2] = q.z; return anchor; }, length: 1.8 },
          stray: false, heading: yaw },
        record: { walker: actor, generation },
      });
    }
  }

  /** Cats on Alderbank garden walls and doorsteps (a few houses), nearest first, spawned out of sight. */
  function perchCats(px, pz) {
    const reach = Math.min(c16.radius, 55);
    let count = 0;
    for (const record of alive.values()) if (record.perch) count++;
    for (const key of loading) if (key.startsWith('perch:')) count++;
    const near = perchSpots.map(spot => ({ spot, d: Math.hypot(spot.position[0] - px, spot.position[2] - pz) }))
      .filter(e => e.d < reach).sort((a, b) => a.d - b.d);
    for (const { spot, d } of near) {
      if (count >= c16.perched) break;
      const key = `perch:${spot.key}`;
      if (alive.has(key) || loading.has(key)) continue;
      const [x, y, z] = spot.position;
      if (d < NO_POP_DISTANCE && inView(x, y, z, 1)) continue;
      count++;
      spawnSpecial(key, 'cat', spot.position, {
        spawn: { perch: { y, radius: spot.kind === 'wall' ? 0.5 : 0.6 }, heading: spot.heading, stray: true },
        record: { perch: spot },
      });
    }
    for (const [key, record] of alive) {
      if (!record.perch) continue;
      const agent = system.agent(record.id);
      const dd = agent ? Math.hypot(agent.x - px, agent.z - pz) : Infinity;
      if (!agent || dd > config.draw || (dd > reach + 10 && !inView(agent.x, agent.y, agent.z))) despawn(key);
    }
  }

  /** A walked dog lets go the moment its walker dies or is recycled (no leash left hanging), then trots off. */
  function releaseWalked() {
    for (const record of alive.values()) {
      if (!record.walker || walkerValid(record)) continue;
      const agent = system.agent(record.id);
      if (agent) { agent.leash = null; agent.stray = true; }
      record.walker = null;
      record.released = true;
    }
  }

  /** Walked and released dogs leave when far, or unseen beyond the no-pop distance. */
  function tendWalked(px, pz) {
    for (const [key, record] of alive) {
      if (!record.walker && !record.released) continue;
      const agent = system.agent(record.id);
      if (!agent) continue;
      const d = Math.hypot(agent.x - px, agent.z - pz);
      const unseen = !inView(agent.x, agent.y, agent.z, 1.2 * record.size);
      if (d > config.draw || (record.released && d > NO_POP_DISTANCE && unseen) || (record.walker && d > c16.radius && unseen)) despawn(key);
    }
  }

  // ---------------------------------------------------------------------------------------------------- drawing
  function setClip(record, name, fade = FADE) {
    const { actions } = record.view;
    const next = actions[name] ?? actions.idle;
    if (record.clip === name && next.isRunning()) return;
    const previous = record.clip && actions[record.clip];
    next.reset();
    next.enabled = true;
    next.setEffectiveWeight(1);
    if (previous && previous !== next && fade > 0) {
      next.play();
      previous.crossFadeTo(next, fade, false);
    } else {
      if (previous && previous !== next) previous.stop();
      next.play();
    }
    record.clip = name;
  }

  function drawAnimal(record, agent, dt) {
    const { view } = record;
    const cam = camera.position;
    const d = Math.hypot(agent.x - cam.x, agent.y - cam.y, agent.z - cam.z);
    // a walked dog shows only with its walker (the crowd hides people beyond its cap; the dog goes with them)
    const walkerHidden = Boolean(record.walker && (!record.walker.visible || record.walker.concealed));
    const visible = !walkerHidden && d < config.draw && inView(agent.x, agent.y, agent.z, 1.1 * record.size);
    view.root.visible = visible;
    if (!visible) { record.accum += dt; return false; }
    // knocked down: a roll onto the side that eases in, holds, and rights itself before the limping flight
    let roll = 0;
    if (agent.state === 'hurt') {
      record.hurtAt ??= time;
      const t = time - record.hurtAt, left = agent.timer;
      roll = 1.3 * Math.min(1, t / 0.22) * Math.min(1, Math.max(0, left) / 0.45);
    } else record.hurtAt = null;
    const limp = agent.limp > 0 && (agent.gait === 'walk' || agent.gait === 'run') ? 0.07 * Math.sin(time * 14) : 0;
    record.roll += ((roll || limp) - record.roll) * Math.min(1, dt * (roll ? 18 : 10));
    view.root.position.set(agent.x, agent.y + record.entry.withers * record.scale * 0.06 * Math.abs(Math.sin(record.roll)), agent.z);
    view.root.rotation.set(0, agent.heading, record.roll);
    const lod = lodLevel(d, tier, record.size);
    if (lod !== record.lod) {
      view.lods.forEach((mesh, level) => { mesh.visible = level === lod; });
      record.lod = lod;
    }
    const shadows = config.shadows && lod < 2 && d < 26;
    if (view.lods[lod].castShadow !== shadows) view.lods[lod].castShadow = shadows;
    const clip = clipFor(agent);
    setClip(record, clip);
    const action = view.actions[record.clip];
    if (action) action.timeScale = agent.gait === 'walk' || agent.gait === 'run' ? agent.rate : 1;
    record.accum += dt;
    if (lod < 2 || frame % config.farEvery === 0) {
      view.mixer.update(record.accum);
      record.accum = 0;
    }
    return true;
  }

  // ------------------------------------------------------------------------------------------------- the frame
  /** Steps the animals. Returns true when anything visible may have changed. */
  /** What the context key acts on near `position`: a treat and a pet alternate (`offersFood`). */
  function contextTarget(position, maxDistance) {
    const target = system.interactable(position, { maxDistance, food: true });
    const agent = target?.action === 'feed' ? system.agent(target.id) : null;
    return agent && !offersFood(agent) ? system.interactable(position, { maxDistance, food: false }) : target;
  }

  function tick(now, { running }) {
    const dt = stepped ? Math.min(0.1, Math.max(0, now - time)) : 0;
    stepped = true;
    time = now;
    if (!started && c16.pets > 0) {
      started = true;
      models.loadManifest().then(() => { ready = true; }).catch(error => { failed = error; if (!signal?.aborted) console.error(error); });
    }
    const pose = player.getPose();
    const driving = vehicles.driving || player.isSeated;
    const [px, py, pz] = pose.position;
    playerPos[0] = px; playerPos[1] = py; playerPos[2] = pz;
    if (!framed) updateFrustum();
    carsNow = nearbyCars(px, pz);
    const birdsLive = running && birds.tick(now, { position: [px, py, pz],
      player: driving ? null : { position: [px, py, pz], velocity: pose.velocity } });
    if (!ready) return birdsLive;
    const speed = Math.hypot(pose.velocity[0], pose.velocity[2]);
    if (!planCenter || time - planAt > PLAN_EVERY && Math.hypot(px - planCenter[0], pz - planCenter[1]) > 6 || time - planAt > 12) {
      const initial = !planCenter;
      plan(px, pz);
      if (c16.pets > 0) {
        populate(px, pz, initial);
        walkDogs(px, pz);
        perchCats(px, pz);
      }
      tendWalked(px, pz);
    }
    if (!running) return false;
    // who is nearest and could be befriended (for kneeling and the hint)
    let near = Infinity;
    for (const record of alive.values()) {
      const agent = system.agent(record.id);
      if (!agent?.spec.tameable || agent.state === 'flee' || agent.state === 'hurt') continue;
      near = Math.min(near, Math.hypot(agent.x - px, agent.z - pz));
    }
    kneel = stepKneel(kneel, { dt, speed, onFoot: !driving, aiming: Boolean(aiming()), near });
    if (driving) system.setPlayer(null);
    else system.setPlayer({ position: [px, py, pz], velocity: pose.velocity, crouched: kneel.kneeling, noise: footNoise(speed), food: true });
    system.setVehicles(carsNow);
    releaseWalked();
    system.step(dt);
    strikeAnimals();
    if (time - memoryAt > 15) { memoryAt = time; writeMemory(system.memory()); }
    if (time - hudAt > 0.15 || caption) {
      hudAt = time;
      lastTarget = driving ? null : contextTarget([px, py, pz], 4);
      showHud(lastTarget, !driving);
    }
    return alive.size > 0 || birdsLive;
  }

  function updateFrustum() {
    camera.updateMatrixWorld();
    viewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(viewMatrix);
    framed = true;
  }

  /** Draws the animals for this frame (after the camera has moved). */
  function render(dt) {
    updateFrustum();
    frame++;
    visibleCount = 0;
    leashList.length = 0;
    for (const record of alive.values()) {
      const agent = system.agent(record.id);
      if (agent && drawAnimal(record, agent, dt)) {
        visibleCount++;
        if (record.walker && record.walker.root?.visible !== false) leashList.push(leashFor(record, agent));
      }
    }
    leashCount = leashes.update(leashList);
    birds.render();
  }

  /** The leash from the walker's hand to the collar (just behind the dog's head, at the withers' height). */
  function leashFor(record, agent) {
    const actor = record.walker;
    const r = actor.root?.position ?? actor.agent.position;
    record.hand ??= [0, 0, 0];
    record.collar ??= [0, 0, 0];
    leashHand([r.x, r.y ?? 0, r.z], actor.yaw ?? 0, record.hand);
    const withers = record.entry.withers * record.scale;
    record.collar[0] = agent.x + Math.sin(agent.heading) * withers * 0.62;
    record.collar[1] = agent.y + withers * 0.98;
    record.collar[2] = agent.z + Math.cos(agent.heading) * withers * 0.62;
    return { from: record.hand, to: record.collar, length: 1.8 };
  }

  const carScratch = [];
  function nearbyCars(px, pz) {
    const out = [];
    carScratch.length = 0;
    scheduler.spatial.query(px, pz, 60, item => item.kind === 'traffic' || item.kind === 'player-car', carScratch);
    for (const car of carScratch) {
      const yaw = car.kind === 'player-car' ? vehicles.heading : car.pose.yaw;
      const speed = car.kind === 'player-car' ? (vehicles.current?.speed ?? car.speed ?? 0) : (car.speed ?? 0);
      out.push({ position: [car.pose.x, 0, car.pose.z], velocity: [Math.sin(yaw) * speed, 0, Math.cos(yaw) * speed], yaw, speed });
    }
    return out;
  }

  function strikeAnimals() {
    const cars = carsNow;
    if (!cars.length) return;
    for (const record of alive.values()) {
      const agent = system.agent(record.id);
      if (!agent || agent.state === 'hurt') continue;
      for (const car of cars) {
        if (!carStrikes({ x: car.position[0], z: car.position[2], yaw: car.yaw, speed: car.speed }, agent.x, agent.z)) continue;
        system.hit(record.id, { kind: 'car', direction: car.velocity, strength: Math.min(2, Math.abs(car.speed) / 8) });
        break;
      }
    }
  }

  // ------------------------------------------------------------------------------------------------- host events
  const unsubscribe = [];
  if (host) {
    unsubscribe.push(host.on('combat:shot', shot => {
      if (!shot?.position) return;
      system.noise({ position: shot.position, kind: 'gunshot' });
      birds.noise(shot.position, 'gunshot');
      if (!shot.end) return;
      for (const record of alive.values()) {
        const agent = system.agent(record.id);
        if (!agent || agent.state === 'hurt') continue;
        const withers = record.entry.withers * record.scale;
        const centre = [agent.x, agent.y + withers * 0.7, agent.z];
        if (shotHits(shot.position, shot.end, centre, withers)) {
          const dir = [shot.end[0] - shot.position[0], 0, shot.end[2] - shot.position[2]];
          // never hurt: a shot dog or cat yelps a warning and bolts (a walked dog cowers behind its walker)
          system.hit(record.id, { kind: 'shot', direction: dir, strength: 0.6, harm: false });
        }
      }
    }));
    unsubscribe.push(host.on('combat:explosion', ({ position, radius = 6 } = {}) => {
      if (!position) return;
      system.noise({ position, kind: 'explosion' });
      birds.noise(position, 'explosion');
      for (const record of alive.values()) {
        const agent = system.agent(record.id);
        if (!agent || agent.state === 'hurt') continue;
        const dx = agent.x - position[0], dz = agent.z - position[2];
        if (Math.hypot(dx, dz) < radius * 0.7) system.hit(record.id, { kind: 'explosion', direction: [dx, 0, dz], strength: 1.5 });
      }
    }));
    unsubscribe.push(host.on('vehicle:impact', detail => {
      const at = detail?.position ?? detail?.point;
      if (Array.isArray(at) && (detail.speed ?? 0) > 4) { system.noise({ position: at, kind: 'crash' }); birds.noise(at, 'crash'); }
    }));
    // pedestrians' and guards' shots (combat:shot is the player's)
    unsubscribe.push(host.on('npc:gunfire', detail => {
      const at = detail?.position ?? detail?.source;
      const position = Array.isArray(at) ? at : at && Number.isFinite(at.x) ? [at.x, at.y ?? 0, at.z] : null;
      if (!position) return;
      system.noise({ position, kind: 'gunshot' });
      birds.noise(position, 'gunshot');
    }));
  }

  return {
    tick,
    render,
    /** The context key (KeyE): feed (you carry treats), then pet. Consumed only when an animal is close enough. */
    action(code) {
      if (code !== 'KeyE' || !ready || vehicles.driving || player.isSeated || aiming()) return false;
      const target = contextTarget(playerPos, 3);
      if (!target?.action) return false;
      const spec = FAUNA_SPECIES[target.species];
      if (target.distance > spec.reach + (target.action === 'feed' ? 1.2 : 0.3) + 0.4) return false;
      const result = system.interact(target.id, target.action);
      const name = target.species;
      if (result.ok) say(target.action === 'feed' ? `You offer a treat: the ${name} eats` : `You pet the ${name}`, 2.2);
      else say(result.reason === 'scared' ? `The ${name} is too nervous` : `Get a little closer to the ${name}`, 2);
      hudAt = 0;
      return true;
    },
    setQuality(next) {
      tier = next;
      config = ANIMAL_TIERS[tier] ?? ANIMAL_TIERS.MEDIUM;
      c16 = C16_TIERS[tier] ?? C16_TIERS.MEDIUM;
      system.setQuality(config.fauna);
      birds.setQuality(tier);
      if (c16.pets === 0) for (const key of [...alive.keys()]) despawn(key);
      planAt = -Infinity;
      planCenter = null;
      for (const record of alive.values()) record.lod = -1;
    },
    get kneeling() { return kneel.kneeling; },
    get visualActivity() { return visibleCount > 0 || birds.visible; },
    get birds() { return birds; },
    birdsDebug: () => birds.debug(),
    /** Cars within 60 m of the player this frame: [{ position, yaw, speed }] (tests frame shots clear of traffic). */
    get cars() { return carsNow; },
    /** Tests: a flock at a bird site (key from birds.sites()) or an area, now. */
    placeFlock: options => birds.place(options),
    /** Tests: the Alderbank wall and doorstep spots where cats sit (nearest is used first). */
    /** Tests: a cat on the perch spot `key` now (its model loaded first). Resolves to the fauna id. */
    async perchCat(key) {
      const spot = perchSpots.find(s => s.key === key) ?? catPerches(city).find(s => s.key === key);
      if (!spot) throw new Error(`No cat spot ${key}`);
      await models.loadManifest();
      const k = `perch:${spot.key}`;
      if (alive.has(k)) despawn(k);
      const entry = pickVariant(k, models.variants('cat', 'HIGH'));
      const model = await models.load(entry.id);
      spawnNow(k, { species: 'cat', zone: null, position: [spot.position[0], spot.position[2]], key: k, seed: null }, model, {
        spawn: { perch: { y: spot.position[1], radius: spot.kind === 'wall' ? 0.5 : 0.6 }, heading: spot.heading, stray: true },
        record: { perch: spot } });
      return alive.get(k).id;
    },
    catSpots: () => perchSpots.map(({ key, kind, position, heading }) => ({ key, kind, position, heading })),
    get system() { return system; },
    get failed() { return failed; },
    debug() {
      return {
        tier, fauna: config.fauna, ready, pets: c16.pets, leashes: leashCount, failed: failed?.message ?? null, planned: planned.size, loading: loading.size,
        models: models.loaded, kneeling: kneel.kneeling, visible: visibleCount,
        hint: prompt.hidden ? null : prompt.textContent, keyShown: !prompt.hidden && !keyElement.hidden,
        target: lastTarget && { id: lastTarget.id, action: lastTarget.action, ready: lastTarget.ready, distance: lastTarget.distance,
          hint: lastTarget.hint?.text ?? null, cue: lastTarget.cue },
        animals: [...alive.values()].map(record => {
          const agent = system.agent(record.id);
          return agent && { id: record.id, key: record.key, model: record.entry.id, species: agent.species, position: [agent.x, agent.y, agent.z],
            heading: agent.heading, state: agent.state, gait: agent.gait, rate: agent.rate, cue: agent.cue, fear: agent.fear,
            trust: agent.trust, follow: Boolean(agent.follow), clip: record.clip, lod: record.lod, visible: record.view.root.visible,
            walker: record.walker?.id ?? null, walkerAt: record.walker ? [record.walker.agent.position.x, record.walker.agent.position.y ?? 0, record.walker.agent.position.z] : null, released: Boolean(record.released), perch: record.perch?.kind ?? null, perched: Boolean(agent.perch?.on) };
        }).filter(Boolean),
      };
    },
    /** Tests: put a chosen individual at a position now (its model loaded and prepared first). */
    async place({ species = 'cat', model, position, heading = 0, key }) {
      await models.loadManifest();
      const variants = models.variants(species, 'HIGH');
      const entry = model ? variants.find(variant => variant.id === model) : variants[0];
      if (!entry) throw new Error(`No ${species} model ${model ?? ''}`);
      const loaded = await models.load(entry.id);
      const k = key ?? `test:${species}:${alive.size}:${Math.round(time * 1000)}`;
      planned.set(k, { species, zone: null, position: [position[0], position[2]], key: k, seed: 7 });
      spawnNow(k, planned.get(k), loaded);
      const record = alive.get(k);
      system.agent(record.id).heading = heading;
      return record.id;
    },
    /** Tests: remove every animal and stop streaming new ones (a clean stage for a scripted encounter). */
    clear({ stream = false } = {}) {
      for (const key of [...alive.keys()]) despawn(key);
      planned.clear();
      planCenter = stream ? null : [Infinity, Infinity];
      planAt = stream ? -Infinity : Infinity;
    },
    dispose() {
      for (const off of unsubscribe) off?.();
      try { writeMemory(system.memory()); } catch { /* disposed */ }
      for (const key of [...alive.keys()]) despawn(key);
      system.dispose();
      birds.dispose();
      leashes.dispose();
      faunaView.removeFromParent();
      models.dispose();
      prompt.remove();
    },
  };
}
