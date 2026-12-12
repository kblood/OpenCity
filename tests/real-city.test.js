// R7-5: the real-scale city (?world=real): generator, tile slicing, collider layout and the world adapter.
import assert from 'node:assert/strict';
import test from 'node:test';
import { REAL_FRAME, generateRealCity, realCityStats } from '../src/game/city/real-city.js';
import { CURB, REAL_TILE, REAL_TILE_ANCHOR, tileIndex } from '../src/game/city/real-tiles.js';
import { REAL_SCALE, kerbToKerb } from '../src/game/city/scale.js';
import { cityTileBounds, createWorld, realLayoutDoc, REAL_GRID, worldFrom } from '../src/game/world/index.js';
import { streetProps, signalPoles } from '../src/game/props/layout.js';
import { generateCity } from '../src/game/city/generate.js';

const city = generateRealCity();
const stats = realCityStats(city);

test('?world=real is picked, legacy stays the default', () => {
  assert.equal(worldFrom(new URLSearchParams('world=real')), 'real');
  assert.equal(worldFrom(new URLSearchParams('')), 'legacy');
  assert.equal(generateCity({ expanded: true }).real, undefined, 'the legacy city is not marked real');
});

test('the city is about 1.2 x 1.2 km with real archetypes only', () => {
  assert.ok(stats.extent[0] >= 1100 && stats.extent[0] <= 1300 && stats.extent[1] >= 1100 && stats.extent[1] <= 1300, String(stats.extent));
  assert.ok(stats.areaKm2 >= 1.2 && stats.areaKm2 <= 1.8);
  // R7-6: the plaza and high-street rows are the storefront-row family, built to real dimensions since B9-2.
  for (const archetype of Object.keys(stats.byArchetype)) assert.match(archetype, /-real$|^storefront-row$|^(safehouse-garage|garage-warehouse)$/);
  for (const need of ['tower-real', 'apartment-real', 'house-real', 'gas-station-real']) assert.ok(stats.byArchetype[need] > 0, need);
});

test('tiles are 192 m, anchored at -48, and the tile index inverts the bounds', () => {
  assert.equal(REAL_TILE, 192);
  assert.equal(tileIndex(REAL_TILE_ANCHOR), 0);
  assert.equal(tileIndex(REAL_TILE_ANCHOR - 0.001), -1);
  assert.equal(tileIndex(REAL_TILE_ANCHOR + REAL_TILE - 0.001), 0);
  for (const tile of city.tiles) {
    assert.equal(tile.maxX - tile.minX, REAL_TILE);
    assert.equal(tile.maxZ - tile.minZ, REAL_TILE);
    assert.equal(tileIndex(tile.minX + 1), tile.column);
    assert.equal(tileIndex(tile.minZ + 1), tile.row);
    assert.equal(tile.id, `${tile.column}:${tile.row}`);
  }
});

test('every structure sits in the tile that owns it (the tile slicing)', () => {
  let checked = 0;
  for (const tile of city.tiles) for (const s of tile.structures) {
    // A site belongs to the tile of its lot centre; its boxes may reach into the next tile by up to half the biggest lot (190 m).
    assert.ok(s.x >= tile.minX - 95 && s.x <= tile.maxX + 95 && s.z >= tile.minZ - 95 && s.z <= tile.maxZ + 95, `${tile.id} owns ${s.x},${s.z}`);
    checked++;
  }
  assert.ok(checked > 1000);
});

test('road surfaces are one kerb-to-kerb strip per street, with the real widths', () => {
  const widths = new Set();
  for (const [x0, z0, x1, z1] of city.roadSurfaces) widths.add(+Math.min(x1 - x0, z1 - z0).toFixed(2));
  assert.ok(widths.has(+kerbToKerb(REAL_SCALE.streets.arterial).toFixed(2)), `arterial ${[...widths]}`);
  for (const w of widths) assert.ok(w >= 8 && w <= 22, `a road ${w} m wide`);
});

test('every block slab is a kerb-high island between the streets, never over a road', () => {
  const roads = city.roadSurfaces;
  let slabs = 0;
  for (const block of city.blocks) for (const [x0, z0, x1, z1] of block.islandPieces ?? []) {
    slabs++;
    assert.ok(x1 > x0 && z1 > z0);
    for (const [r0, s0, r1, s1] of roads) {
      const overlapX = Math.min(x1, r1) - Math.max(x0, r0), overlapZ = Math.min(z1, s1) - Math.max(z0, s0);
      assert.ok(!(overlapX > 0.05 && overlapZ > 0.05), `a slab ${[x0, z0, x1, z1]} covers a road ${[r0, s0, r1, s1]}`);
    }
  }
  assert.ok(slabs > 40);
});

test('the lane graph is the R7-2 multi-lane network with sidewalks and spawns', () => {
  assert.ok(stats.junctions > 20 && stats.lanes > 100 && stats.connectors > stats.lanes);
  assert.ok(city.laneGraph.walk, 'a pedestrian graph');
  assert.ok(city.spawns.vehicles.length > 100);
  assert.ok(city.spawns.sidewalks.length > 100);
  assert.equal(city.spawns.player.position[1], CURB);
  assert.deepEqual(city.districtVehicleSpawns, []);
});

test('buildings come from the kit with real sizes and lots on the curb', () => {
  const towers = city.buildingSites.filter(s => s.site.archetype === 'tower-real');
  assert.ok(towers.length >= 8);
  for (const site of city.buildingSites) {
    assert.ok(site.bounds, 'a placed site has bounds');
    assert.equal(site.lot.y, CURB);
  }
  const top = Math.max(...towers.map(t => Math.max(...t.boxes.map(b => b.at[1] + b.size[1] / 2))));
  assert.ok(top > 60, `the tallest tower reaches ${top} m`);
});

test('colliders: structures are finite boxes and a real share is solid', () => {
  assert.ok(stats.solid > 10_000);
  for (const tile of city.tiles) for (const s of tile.structures) {
    assert.ok([s.x, s.y, s.z, s.width, s.height, s.depth].every(Number.isFinite), `${tile.id} has a bad box`);
    assert.ok(s.width > 0 && s.height > 0 && s.depth > 0, `${tile.id} has a degenerate box`);
  }
});

test('street props and signals read the real network', () => {
  const props = streetProps(city), poles = signalPoles(city);
  assert.ok(props.props.length > 200);
  assert.ok(poles.length >= 4 * 20);
  for (const pole of poles) assert.ok(Number.isInteger(pole.tile) || typeof pole.tile === 'string' || pole.tile !== undefined);
});

test('every real street prop faces its road, as legacy props do (yaw = the outward normal)', () => {
  // The prop's own street is the nearest one running across its facing (a corner prop is not judged by the cross street); a step
  // along the yaw must bring the prop closer to that street's centre line.
  const toStreet = (x, z, [nx, nz]) => Math.min(...city.network.links.map(({ line }) => {
    const a = line[0], b = line.at(-1), dx = b[0] - a[0], dz = b[1] - a[1], length = Math.hypot(dx, dz);
    if (Math.abs(nx * dx + nz * dz) / length > 0.5) return Infinity;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (length * length)));
    return Math.hypot(x - a[0] - t * dx, z - a[1] - t * dz);
  }));
  const away = streetProps(city).props.filter(({ x, z, yaw }) => {
    const n = [Math.sin(yaw), Math.cos(yaw)];
    return toStreet(x + n[0], z + n[1], n) >= toStreet(x, z, n);
  });
  assert.deepEqual(away.map(prop => prop.id), []);
});

test('the world adapter: real tiles are kit tiles in a 768 m cell grid anchored at the cell corner -432', () => {
  assert.deepEqual(REAL_GRID.tileAnchor, [-48, -48]);
  assert.equal(REAL_GRID.cell / REAL_GRID.tile, 4);
  assert.equal(REAL_GRID.cellAnchor[0], REAL_GRID.tileAnchor[0] - 2 * REAL_GRID.tile);
  const doc = realLayoutDoc(city);
  const world = createWorld(city, doc, { name: 'real', gridSpec: REAL_GRID });
  const keys = new Set();
  for (const tile of city.tiles) {
    const info = world.tile(tile);
    assert.ok(info, `tile ${tile.id} has world info`);
    const b = cityTileBounds(city, tile);
    assert.deepEqual(world.grid.tileBounds(info.i, info.j), [b.minX, b.minZ, b.maxX, b.maxZ]);
    keys.add(info.key);
  }
  assert.equal(keys.size, city.tiles.length);
  assert.equal(world.inspect().tilesBySection.S1, city.tiles.length);
});

test('REAL_FRAME districts keep clear of the arterials', () => {
  for (const d of REAL_FRAME.districts) for (const [x, z] of d.polygon) {
    assert.ok(Math.abs(x) > 4 && Math.abs(z) > 4, `${d.id} corner ${x},${z} sits on an arterial axis`);
  }
});
