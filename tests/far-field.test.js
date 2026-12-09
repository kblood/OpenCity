// R4-1 Skyline: the far field's content for both cities, its draw budget per tier, the tile hand-off with the near city
// and the fog re-tune. Browser checks (screenshots per tier, day and night) are in docs/evidence/r4-1/.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { DEFAULT_SEED, generateCity } from '../src/game/city/generate.js';
import { generateRealCity } from '../src/game/city/real-city.js';
import { applySites } from '../src/game/buildings/sites.js';
import {
  DISTRICT_PROFILES, SEA_LEVEL, applyFarFog, cityMasses, createCityFarField, createNearCull, drawnGround, farFieldEnabled, fogFor, groundHalf, groundHeight, nearSeaOf, shelfShareOf,
  LANDMARKS, NODE_PEAKS, horizonTerrain, macroWorld, regionContent, regionNodes,
} from '../src/game/city/far-field.js';
import { FAR_TIERS, farFogFactor, planBatches, tierMasses } from '../src/vendor/extensions/far-field/index.js';
import { QUALITY } from '../src/game/quality.js';

const macro = JSON.parse(readFileSync(new URL('../docs/evidence/w0/world-macro.v1.json', import.meta.url), 'utf8'));
const legacy = generateCity({ seed: DEFAULT_SEED, expanded: true });
applySites(legacy);
const real = generateRealCity({});

function content(city) {
  const world = macroWorld(macro, city);
  const ground = groundHeight(world), inner = city.cityEdge + 30;
  const region = regionContent(macro, world, [-city.cityEdge - 40, -city.cityEdge - 40, city.cityEdge + 40, city.cityEdge + 40], { ground: drawnGround(ground, inner) });
  return { world, region, terrain: horizonTerrain(world, ground, { inner }), masses: cityMasses(city).concat(region.masses) };
}
const built = { legacy: content(legacy), real: content(real) };

test('far tree clumps stay 500 m past the playable edge, where a clump seen down a street would read as a box', () => {
  for (const [name, city] of [['legacy', legacy], ['real', real]]) {
    const trees = built[name].region.masses.filter(m => m.type === 'trees');
    const e = city.cityEdge + 40 + 500;
    assert.ok(trees.length > 1000, `${name}: ${trees.length} far trees`);
    assert.ok(trees.every(t => Math.abs(t.x) >= e - 15 || Math.abs(t.z) >= e - 15), `${name}: a clump inside the clear band`);
  }
});

test('the far sea starts with the bay shelf colour: more on the shallow real harbour than on the dredged legacy one', () => {
  const r = shelfShareOf(real), l = shelfShareOf(legacy);
  assert.ok(r > l && l > 0.05 && r < 0.4, `real ${r.toFixed(3)}, legacy ${l.toFixed(3)}`);
  assert.equal(shelfShareOf({}), 0, 'no bay: no shelf');
});

test('every legacy building has a far mass inside it, on its own tile', () => {
  const masses = cityMasses(legacy);
  const buildings = legacy.tiles.flatMap(tile => tile.blocks.flatMap(block => block.buildings.map(b => ({ b, tile }))));
  assert.ok(buildings.length > 150);
  for (const { b, tile } of buildings) {
    const m = masses.find(m => m.kind === 'box' && m.x === b.x && m.z === b.z && m.type !== 'slab');
    assert.ok(m, `no far mass for the building at ${b.x}, ${b.z}`);
    assert.equal(m.tile, tile.id);
    assert.ok(m.width < b.width && m.depth < b.depth && m.y1 < legacy.grid.curb + b.height, 'a far mass sits inside its building');
    assert.ok(m.facade, 'the far mass carries the same R7-4 facade numbers');
  }
  // The B9 sites are there too (as their solid shells), on the tile that draws them.
  for (const site of legacy.buildingSites) assert.ok(masses.some(m => m.type === site.site.archetype && m.tile != null), site.id);
});

test('every real-city site becomes oriented far volumes inside its lot, with the tower heights kept', () => {
  const masses = cityMasses(real);
  assert.ok(masses.every(m => m.tile != null), 'every city mass hands over by tile');
  const towers = masses.filter(m => m.type === 'tower-real' && m.kind === 'box');
  assert.ok(Math.max(...towers.map(m => m.y1)) > 100, 'the 107 m towers keep their height');
  for (const site of real.sites) {
    const { min, max } = site.bounds;
    const tile = real.tiles.find(t => t.structures.length && site.lot.x >= t.minX && site.lot.x < t.maxX && site.lot.z >= t.minZ && site.lot.z < t.maxZ);
    const own = masses.filter(m => m.tile === tile.id && m.x >= min[0] && m.x <= max[0] && m.z >= min[1] && m.z <= max[1] && m.type === site.site.archetype);
    assert.ok(own.length, `${site.id} has far volumes`);
  }
  assert.ok(masses.filter(m => m.type === 'station').length >= 3, 'police stations and depots are in the skyline');
});

test('the region fills the W0 districts outside the playable city, on land, standing on the drawn ground', () => {
  for (const [name, city] of [['legacy', legacy], ['real', real]]) {
    const { region, world } = built[name];
    assert.ok(region.masses.length > 10000, `${name}: a state-sized region (${region.masses.length})`);
    const edge = city.cityEdge + 40;
    for (const m of region.masses) {
      assert.ok(Math.abs(m.x) > edge || Math.abs(m.z) > edge, 'no region mass inside the playable city');
      if (m.kind !== 'gable' && m.type !== 'deck' && !m.offshore) assert.ok(!world.wet(m.x, m.z), 'no region mass in the water');
    }
    // A causeway crosses the water on a deck, so the lights along it stand on something.
    const decks = region.masses.filter(m => m.type === 'deck');
    assert.ok(decks.length > 0 && decks.every(m => m.y1 < 4), `${name}: causeway decks over the water`);
    for (let i = 0; i < region.lights.length; i += 3) {
      const x = region.lights[i], z = region.lights[i + 2];
      if (!world.wet(x, z)) continue;
      const onDeck = decks.some(d => Math.hypot(d.x - x, d.z - z) < Math.hypot(d.width / 2, d.depth / 2) + 4);
      assert.ok(onDeck, `${name}: a light over water stands on a deck`);
    }
    assert.ok(region.masses.some(m => m.y1 - m.y0 > 120), 'the CBD districts have towers');
    assert.ok(region.lights.length / 3 > 10000, 'street lights to the horizon');
  }
  // Every W0 district has a profile entry (null = open land), so a new district is a conscious choice.
  for (const d of macro.districts) assert.ok(d.id in DISTRICT_PROFILES, d.id);
});

test('the horizon agrees with the near city: its sea is water, its ground plane is land', () => {
  for (const [name, city] of [['legacy', legacy], ['real', real]]) {
    const { world, terrain } = built[name];
    const half = groundHalf(city);
    assert.equal(world.wet(city.cityEdge + 200, 0), true, `${name}: the bay east of the city`);
    assert.equal(world.wet(-half + 20, 0), false, `${name}: the ground plane west of the city`);
    // The far sea fades in over the last 300 m of the game's own sea, which covers the bay east of the city.
    const { rect: [x0, z0, x1, z1], band } = nearSeaOf(city);
    assert.ok(band === 500 && x0 < city.cityEdge && x1 > city.cityEdge + 400 && z0 < -city.cityEdge && z1 > city.cityEdge, `${name}: near sea`);
    // Land meets the ground plane (0.1 m over it) at the inner edge; the sea floor is under the sea level, bar the beach
    // ramp that takes a shore down through the sea surface where the water really ends (terrain.js shoreline).
    const p = terrain.positions;
    let dry = 0, wet = 0;
    for (let i = 0; i < terrain.water.length; i++) {
      if (terrain.water[i]) { assert.ok(p[i * 3 + 1] < 0, 'sea floor and beach under the ground plane'); wet++; dry += p[i * 3 + 1] >= SEA_LEVEL ? 1 : 0; }
      else assert.ok(p[i * 3 + 1] >= 0, 'land over the ground plane');
    }
    assert.ok(dry < wet * 0.1, `${name}: beaches are a thin ramp (${dry} of ${wet})`);
    const peak = Math.max(...Array.from({ length: p.length / 3 }, (_, i) => p[i * 3 + 1]));
    assert.ok(peak > 250, `${name}: the Thornback range stands on the horizon (${peak.toFixed(0)} m)`);
  }
});

test('draws per tier stay within budget: HIGH 18, MEDIUM 14, LOW 8, MINIMAL 3', () => {
  assert.ok(FAR_TIERS.HIGH.maxDraws <= 18 && FAR_TIERS.MINIMAL.maxDraws <= 3, 'the R4-1 budget');
  for (const name of ['legacy', 'real']) {
    for (const [tier, settings] of Object.entries(FAR_TIERS)) {
      const batches = planBatches(tierMasses(built[name].masses, settings), settings);
      const draws = batches.length + 1 + (settings.sea ? 1 : 0) + (settings.lights ? 1 : 0);
      assert.ok(draws <= settings.maxDraws, `${name} ${tier}: ${draws} draws`);
    }
    assert.ok(tierMasses(built[name].masses, FAR_TIERS.HIGH).some(m => Math.hypot(m.x, m.z) > 6000), 'HIGH reaches Garrow, 7 km north');
  }
  // R4 L1: silhouettes to 1.5 km on HIGH and MEDIUM, 600 m on LOW (the city masses alone reach that far).
  assert.ok(FAR_TIERS.HIGH.cityReach >= 1500 && FAR_TIERS.MEDIUM.cityReach >= 1500 && FAR_TIERS.LOW.cityReach >= 600);
  for (const tier of Object.keys(FAR_TIERS)) assert.ok(FAR_TIERS[tier].far > 3 * QUALITY[tier].distance, `${tier} camera far plane`);
});

test('a city mass is drawn exactly when its near tile is not', async () => {
  const scene = new THREE.Scene();
  const far = createCityFarField({ scene, city: real, facades: null, tier: 'HIGH', search: '', loadMacro: async () => macro });
  const stats = await far.ready;
  assert.ok(stats.batches >= 10 && stats.meshes <= FAR_TIERS.HIGH.maxDraws, JSON.stringify(stats));
  const tileIds = real.tiles.map(t => t.id);
  const shown = new Set(tileIds.slice(0, 6));
  assert.ok(far.setNearTiles(shown) > 0, 'the changed batches upload their flags');
  const cityMasses = cityMasses_(far);
  assert.ok(cityMasses.length > 500);
  for (const { tile, flag } of cityMasses) assert.equal(flag, shown.has(tile) ? 2 : 0, `tile ${tile}`);
  assert.equal(far.setNearTiles(shown), 0, 'the same set uploads nothing');
  far.setTier('MINIMAL');
  for (const { tile, flag } of cityMasses_(far)) assert.equal(flag, shown.has(tile) ? 2 : 0, 'a tier rebuild keeps the hand-off');
  assert.ok(far.stats().meshes <= FAR_TIERS.MINIMAL.maxDraws);
  far.dispose();
  assert.equal(scene.children.length, 0);
});
function cityMasses_(far) {
  return far.root.children.flatMap(mesh => {
    const t = mesh.userData.farTiles;
    return t ? t.tiles.flatMap((tile, i) => (tile == null ? [] : [{ tile, flag: t.groups[i] }])) : [];
  });
}

test('the fog opens to the haze on a clear day and closes in to the old fog wall in a fog bank', () => {
  const fog = new THREE.Fog('#fff', 1, 2);
  const weather = fogDensity => ({ fog: fogDensity, applyFog(f, near, far) {
    f.near = near * (1 - 0.97 * Math.sqrt(fogDensity)); f.far = Math.max(f.near + 1, far * (1 - 0.84 * fogDensity ** 0.7));
  } });
  const distance = QUALITY.HIGH.distance;
  const haze = applyFarFog(fog, weather(0), 'HIGH', distance);
  assert.equal(haze.clearFar, fogFor('HIGH').far);
  assert.equal(haze.far, haze.clearFar, 'clear day: the far field keeps its whole haze');
  // The near field hazes like the far field: 1 - exp(-d / L), not three's linear fog that is opaque at fog.far.
  for (const d of [100, 1500, 4000]) {
    assert.ok(Math.abs(farFogFactor(fog, d) - (1 - Math.exp(-d / FAR_TIERS.HIGH.aerial))) < 1e-9, `clear day at ${d} m`);
  }
  applyFarFog(fog, weather(0.6), 'HIGH', distance);
  const legacyFog = new THREE.Fog('#fff', 1, 2);
  weather(0.6).applyFog(legacyFog, distance * 0.46, distance);
  assert.ok(Math.abs(fog.far - legacyFog.far) < 1e-6 && Math.abs(fog.near - legacyFog.near) < 1e-6, 'a fog bank is the old near fog');
});

test('R4-1b skyline: towers cluster at the downtowns and stations, landmarks and aviation lights stand on it', () => {
  const { world, region } = built.real;
  const nodes = regionNodes(macro, world);
  const garrow = nodes.find(n => n.id === 'st-garrow-central');
  assert.equal(garrow?.peak, NODE_PEAKS.cbd.peak, 'Garrow Central is a downtown station');
  assert.ok(nodes.some(n => n.id === 'garrow-downtown') && nodes.some(n => n.id === 'larkspur-mall'));
  // A long-tailed height spread round Garrow: many mid-rises, some towers, a handful over 180 m.
  const near = region.masses.filter(m => m.kind === 'box' && m.type !== 'landmark' && Math.hypot(m.x - 300, m.z + 6900) < 1600 && m.y0 < 60);
  const heights = near.map(m => m.h ?? m.y1 - m.y0);
  const over = h => heights.filter(x => x >= h).length;
  assert.ok(over(180) >= 3 && over(180) <= 40, `${over(180)} over 180 m`);
  assert.ok(over(100) > over(180) * 2 && over(40) > over(100) * 2, `${over(40)} / ${over(100)} / ${over(180)}`);
  const forms = new Set(region.masses.filter(m => m.form).map(m => m.form));
  assert.ok(['setback', 'crown', 'spire', 'stepped', 'slab'].every(f => forms.has(f)), [...forms].join());
  // The Customs Tower is the tallest thing in Garrow; the mast carries its lights up.
  const tower = region.masses.filter(m => m.type === 'landmark' && Math.hypot(m.x - 300, m.z + 6900) < 40);
  assert.ok(Math.max(...tower.map(m => m.y1)) > LANDMARKS['garrow-tower'].height);
  assert.ok(region.beacons.length / 3 > 20 && region.beacons.length % 3 === 0, 'aviation lights on the tall towers');
  // The strand's beach lots get condo slabs.
  assert.ok(region.masses.some(m => m.type === 'condo' && m.x > 1500 && Math.abs(m.z) < 1500), 'condos on the Strand');
  // The real city's 107 m towers carry an aviation light each.
  assert.ok(cityMasses(real).filter(m => m.beacon).length >= 8);
});

test('the haze is paler than the sky by day and glows warm over the city at night', () => {
  const weather = (dark, fogDensity = 0) => ({ fog: fogDensity, dark, applyFog(f, near, far) { f.near = near; f.far = far; } });
  const sky = new THREE.Color(0.2, 0.4, 0.95);
  const fog = new THREE.Fog(sky.clone(), 1, 2);
  applyFarFog(fog, weather(0), 'HIGH', QUALITY.HIGH.distance);
  assert.ok(fog.color.r > sky.r && fog.color.b < sky.b, 'paler, whiter towards the horizon by day');
  const once = fog.color.clone();
  applyFarFog(fog, weather(0), 'HIGH', QUALITY.HIGH.distance);
  assert.ok(fog.color.equals(once), 'not twice in a frame');
  const night = new THREE.Fog(new THREE.Color(0.004, 0.006, 0.02), 1, 2);
  applyFarFog(night, weather(1), 'HIGH', QUALITY.HIGH.distance);
  assert.ok(night.color.r > night.color.b, 'the city glow at night');
});

test('?farField=off is the baseline', () => {
  assert.equal(farFieldEnabled('?farField=off'), false);
  assert.equal(farFieldEnabled('?world=real'), true);
  assert.equal(createCityFarField({ scene: new THREE.Scene(), city: legacy, search: '?farField=off' }), null);
});

test('the near cull puts back the old far plane for near-only systems, without touching their visibility', () => {
  const root = new THREE.Group();
  const box = new THREE.BoxGeometry(1, 1, 1), material = new THREE.MeshBasicMaterial();
  const near = new THREE.Mesh(box, material), far = new THREE.Mesh(box, material), hidden = new THREE.Mesh(box, material);
  near.position.set(100, 0, 0); far.position.set(300, 0, 0); hidden.position.set(10, 0, 0); hidden.visible = false;
  root.add(near, far, hidden);
  root.updateMatrixWorld(true);
  const camera = new THREE.PerspectiveCamera();
  const roots = [];
  const cull = createNearCull(() => roots);
  cull.update(camera, 214);
  assert.ok(far.layers.test(camera.layers), 'a root culls only once it joins');
  roots.push(root);
  cull.update(camera, 214);
  assert.ok(near.layers.test(camera.layers));
  assert.ok(!far.layers.test(camera.layers), 'past the near distance');
  assert.ok(hidden.layers.test(camera.layers) && !hidden.visible, 'its own visibility is left alone');
  camera.position.set(250, 0, 0);
  camera.updateMatrixWorld(true);
  cull.update(camera, 214);
  assert.ok(far.layers.test(camera.layers), 'back when the camera comes near');
  cull.update(camera, 20);
  assert.ok(!near.layers.test(camera.layers), 'a tier change re-culls');
  cull.reset();
  assert.ok(near.layers.test(camera.layers) && far.layers.test(camera.layers));
});
