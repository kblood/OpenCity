// C16 city birds: pigeon flocks on the plaza, sidewalks and park, gulls over Brindle Quay and the pond
// (docs/C16_ANIMALS_NOTES.md). The flocks are GameSystems' fauna flock.js (pure); every bird of a species is one
// instanced draw from fauna-view (wings, head and legs posed in the vertex shader). This module streams flocks round the
// player within the tier's bird budget (new flocks only where nobody sees them appear), feeds them the people and cars
// nearby and the noises of the city (shots, explosions, crashes), and draws them.
import * as THREE from 'three';
import { createBirdFlocks } from '../../vendor/extensions/fauna/index.js';
import { createBirdRenderer } from '../../vendor/extensions/fauna-view/index.js';
import { C16_TIERS, cityBirdSites, cityFloor, planFlocks } from './sites.js';

const PLAN_EVERY = 1.2; // s
const NO_POP_DISTANCE = 24; // m: a flock never appears or vanishes in view closer than this
const PEOPLE_RADIUS = 30; // m round the player: walkers the birds react to

export function createCityBirds({ scene, camera, city, ground, scheduler, tier = 'MEDIUM', cars = () => [], emit = () => {} }) {
  let config = C16_TIERS[tier] ?? C16_TIERS.MEDIUM;
  const sites = cityBirdSites(city);
  const siteByKey = new Map(sites.map(site => [site.key, site]));
  const floor = cityFloor(city);
  const flocks = createBirdFlocks({ seed: city.seed, ground, floor, emit });
  const renderer = createBirdRenderer({ THREE, parent: scene, capacity: { pigeon: C16_TIERS.HIGH.birds, gull: 18 },
    castShadow: config.shadows, receiveShadow: false });
  const live = new Map(); // site key -> flock id
  const frustum = new THREE.Frustum(), viewProjection = new THREE.Matrix4(), sphere = new THREE.Sphere();
  let wanted = new Map(), planAt = -Infinity, planCenter = null, time = 0, drawn = { near: 0, far: 0, culled: 0 };
  let flushes = 0, lastFlush = null;
  const scratch = [], people = [];

  function updateFrustum() {
    camera.updateMatrixWorld();
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(viewProjection);
  }
  function seen(x, y, z, radius) {
    sphere.center.set(x, y, z);
    sphere.radius = radius;
    return frustum.intersectsSphere(sphere);
  }
  const siteRadius = site => site.area?.radius ?? (site.area ? Math.hypot(site.area.max[0] - site.area.min[0], site.area.max[1] - site.area.min[1]) / 2 : 6);

  function plan(px, pz, initial) {
    updateFrustum();
    wanted = new Map(planFlocks(sites, { position: [px, pz], radius: config.radius, budget: config.birds }).map(e => [e.site.key, e.count]));
    planCenter = [px, pz];
    planAt = time;
    // leave first (frees budget): sites no longer wanted, where nobody sees the flock go
    for (const [key, id] of live) {
      if (wanted.has(key)) continue;
      const state = flocks.state(id);
      const [cx, cz] = state?.center ?? siteByKey.get(key).center;
      const d = Math.hypot(cx - px, cz - pz);
      if (initial || d > config.draw || (d > NO_POP_DISTANCE && !seen(cx, ground(cx, cz) + 2, cz, siteRadius(siteByKey.get(key)) + 4))) {
        flocks.removeFlock(id);
        live.delete(key);
      }
    }
    let count = flocks.count;
    for (const [key, size] of wanted) {
      if (live.has(key) || count + size > config.birds) continue;
      const site = siteByKey.get(key);
      const [cx, cz] = site.center;
      const d = Math.hypot(cx - px, cz - pz);
      if (!initial && d < NO_POP_DISTANCE + siteRadius(site) && seen(cx, ground(cx, cz) + 1, cz, siteRadius(site) + 2)) continue;
      live.set(key, flocks.addFlock({ species: site.species, count: size, area: site.area ?? null, perches: site.perches ?? null, key }));
      count += size;
    }
  }

  /** The player and the walkers round them, as the flocks' people. */
  function gatherPeople(player) {
    people.length = 0;
    if (player) people.push(player);
    if (!scheduler?.spatial || !player) return people;
    scratch.length = 0;
    scheduler.spatial.query(player.position[0], player.position[2], PEOPLE_RADIUS, item => item.kind === 'pedestrian' && !item.agent?.dead && !item.expired, scratch);
    for (const actor of scratch) {
      const p = actor.agent.position, v = actor.agent.intent?.velocity;
      people.push({ position: [p.x, p.y ?? 0, p.z], velocity: [v?.x ?? 0, 0, v?.z ?? 0] });
    }
    return people;
  }

  return {
    /** Steps the flocks. player: { position, velocity } on foot, or null when driving. Returns true when birds are live. */
    tick(now, { player, position }) {
      const dt = time ? Math.min(0.1, Math.max(0, now - time)) : 0;
      time = now;
      const [px, , pz] = position;
      if (!planCenter || (time - planAt > PLAN_EVERY && Math.hypot(px - planCenter[0], pz - planCenter[1]) > 6) || time - planAt > 10) {
        plan(px, pz, !planCenter);
      }
      flocks.setPeople(gatherPeople(player));
      flocks.setVehicles(cars());
      if (dt > 0) flocks.step(dt);
      return flocks.count > 0;
    },
    /** Draws the birds (after the camera moved). */
    render() {
      drawn = renderer.update(flocks.birds, camera, { maxDistance: config.draw, farDistance: config.far });
      return drawn.near + drawn.far > 0;
    },
    noise(position, kind) {
      if (Array.isArray(position)) flocks.noise({ position, kind });
    },
    onFlush(detail) { flushes++; lastFlush = { ...detail, at: time }; },
    setQuality(next) {
      tier = next;
      config = C16_TIERS[tier] ?? C16_TIERS.MEDIUM;
      renderer.setShadows(config.shadows);
      planAt = -Infinity;
      planCenter = null;
      for (const id of live.values()) flocks.removeFlock(id);
      live.clear();
    },
    get flocks() { return flocks; },
    get count() { return flocks.count; },
    get visible() { return drawn.near + drawn.far > 0; },
    debug() {
      const modes = { ground: 0, air: 0, perch: 0 };
      for (const b of flocks.birds) modes[b.mode]++;
      return { tier, budget: config.birds, birds: flocks.count, modes, drawn, flushes, lastFlush, triangles: renderer.triangles,
        flocks: [...live].map(([key, id]) => ({ key, ...flocks.state(id) })) };
    },
    /** Tests: put a flock at a site now (by key) or at an area, whatever the plan says. */
    place({ key, species = 'pigeon', count = 8, area, perches }) {
      const site = key && siteByKey.get(key);
      const k = key ?? `test:${species}:${live.size}`;
      if (live.has(k)) flocks.removeFlock(live.get(k));
      const id = flocks.addFlock({ species: site?.species ?? species, count, area: site?.area ?? area ?? null, perches: site?.perches ?? perches ?? null, key: k });
      live.set(k, id);
      planAt = time; // hold the plan a moment
      return id;
    },
    sites: () => sites.map(({ key, species, kind, center, count }) => ({ key, species, kind, center, count })),
    floor,
    dispose() {
      flocks.dispose();
      renderer.dispose();
      live.clear();
    },
  };
}
