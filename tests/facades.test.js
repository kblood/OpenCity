// R7-4 facades in the legacy city: every building gets a valid spec, the facade numbers ride the existing batches (no
// extra draws), and `?facades=off` gives back the plain city.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene } from 'three';
import { DEFAULT_SEED, generateCity } from '../src/game/city/generate.js';
import { createCityView } from '../src/game/city/view.js';
import { downtownFacade, facadesEnabled, houseFacade, shedFacade, structureFacade } from '../src/game/city/facades.js';
import { reserveBusinessLots } from '../src/game/business/lots.js';
import { applySites } from '../src/game/buildings/sites.js';
import { kitSite } from '../src/vendor/extensions/facades/kit.js';
import { buildSite, createNamer, seeded } from '../src/vendor/extensions/buildings/index.js';

function stubDocument(t) {
  const document = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: () => ({ getContext: () => ({ fillRect() {} }) }),
  } });
  t.after(() => {
    if (document) Object.defineProperty(globalThis, 'document', document);
    else delete globalThis.document;
  });
}

const meshes = scene => {
  const out = [];
  scene.traverse(object => { if (object.isMesh) out.push(object); });
  return out;
};

test('every legacy building gets a stable, valid facade spec', () => {
  const city = generateCity({ seed: DEFAULT_SEED, expanded: true });
  const blocks = [...city.blocks, ...(city.districtBlocks ?? [])];
  const kinds = new Map();
  for (const block of blocks) for (const building of block.buildings) {
    const pick = building.style === 'house' ? houseFacade : building.style === 'shed' ? shedFacade : b => downtownFacade(b, block);
    const spec = pick(building);
    assert.ok(spec.layer && spec.scheme, 'spec has a layer and a scheme');
    assert.deepEqual(pick(building), spec, 'same building, same facade');
    kinds.set(`${spec.layer}/${spec.scheme}`, (kinds.get(`${spec.layer}/${spec.scheme}`) ?? 0) + 1);
  }
  assert.ok(kinds.size >= 6, `a varied city: ${[...kinds.keys()].join(', ')}`);
});

test('facades ride the existing batches: no extra draws, attributes on the mass batch', async t => {
  stubDocument(t);
  const warn = t.mock.method(console, 'warn', () => {});
  const city = generateCity({ seed: 1704 });
  const onScene = new Scene(), offScene = new Scene();
  const on = createCityView(onScene, city, { search: '' });
  const off = createCityView(offScene, generateCity({ seed: 1704 }), { search: '?facades=off' });
  t.after(() => { on.dispose(); off.dispose(); });
  await on.facadesReady;   // no atlas in node: the fallbacks stay and nothing throws
  assert.ok(warn.mock.callCount() <= 1);
  assert.ok(on.facades && !off.facades);
  assert.equal(facadesEnabled('?facades=off'), false);
  // The flat window planes are gone (the facade draws the windows), so the facade city never draws more meshes.
  assert.ok(meshes(onScene).length <= meshes(offScene).length, `${meshes(onScene).length} <= ${meshes(offScene).length}`);
  const mass = onScene.getObjectByName(`City ${city.chunks[0].row},${city.chunks[0].column}`).getObjectByName('Building masses and sidewalks');
  const facadeA = mass.geometry.getAttribute('facadeA');
  assert.ok(facadeA, 'the mass batch carries facade attributes');
  let faceted = 0;
  for (let i = 0; i < facadeA.count; i++) if (facadeA.getX(i) > 0) faceted++;
  assert.ok(faceted > 0 && faceted <= mass.count);
  assert.ok(mass.material.customProgramCacheKey().includes('facade'), 'patched program');
  assert.ok(!offScene.getObjectByName(`City ${city.chunks[0].row},${city.chunks[0].column}`).getObjectByName('Building masses and sidewalks').geometry.getAttribute('facadeA'));
});

test('real-size sites (R7-3) take the kit facade on their wall boxes and room-facing panes', () => {
  const namer = createNamer(seeded(3));
  const site = buildSite({ archetype: 'apartment-real', id: 'test-apartment', lot: { x: 0, y: 0, z: 0, yaw: 0 }, seed: 7, namer });
  const mapped = kitSite(site);
  assert.ok(mapped.boxes.some(Boolean), 'wall boxes mapped');
  assert.ok(mapped.panes.some(Boolean), 'upper-floor flats get interior-mapped panes');
});

test('business lot shells take textured walls and a coped membrane roof; their fittings stay plain', () => {
  const city = generateCity({ expanded: true });
  const { lots } = reserveBusinessLots(city);
  assert.ok(lots.length > 0, 'the streamed city has business lots');
  const parts = lots.flatMap(lot => lot.structures);
  const walls = parts.filter(part => part.shell === 'wall');
  const roofs = parts.filter(part => part.shell === 'roof');
  assert.ok(walls.length >= lots.length * 4 && roofs.length === lots.length);
  for (const wall of walls) {
    const spec = structureFacade(wall);
    assert.equal(spec.scheme, 'none');
    assert.ok(['stucco', 'concrete'].includes(spec.layer));
  }
  for (const roof of roofs) assert.equal(structureFacade(roof).scheme, 'coping');
  assert.ok(parts.filter(part => !part.shell).every(part => structureFacade(part) === null), 'counters, shelves and pumps stay plain');
});

test('legacy B9 sites: building bodies (the motel block) take textured walls and a membrane roof', () => {
  const city = generateCity({ expanded: true });
  const sites = applySites(city);
  const motel = sites.find(site => site.archetype === 'motel');
  assert.ok(motel && !motel.facade, 'the motel is a legacy shell (no kit facade)');
  const parts = city.tiles.flatMap(tile => tile.structures).filter(part => part.b9 && part.solid && !part.hidden);
  const bodies = parts.filter(part => part.height >= 2.2 && part.width * part.depth >= 6);
  assert.ok(bodies.length > 0, 'the legacy sites have building bodies');
  for (const body of bodies) {
    const spec = structureFacade(body);
    assert.equal(spec.scheme, 'none');
    assert.equal(spec.roof, 'membrane');
  }
});
