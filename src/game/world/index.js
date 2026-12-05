// W0 Phase 2: the world-layout adapter. It puts the city the game generates today into the GameSystems world-layout
// frame (the 96 m tile grid, sections, per-tile seeds, floating origin) without changing anything that is drawn or
// simulated: tiles are only looked up, never modified.
//
//   ?world=legacy    (default) a one-section layout that spans exactly today's city
//   ?world=solvarra  the full-state macro layout (docs/evidence/w0/world-macro.v1.json); today's city is the metro
//                    core S1, at the same coordinates. Nothing outside the legacy city is generated yet (W2 onwards).
//
// Coordinates. Kit tile (i, j) covers x in [-48 + 96 i, 48 + 96 i], so tile (0, 0) is centred on the origin. Legacy
// tiles start at -144 with a 96 m pitch, so each legacy tile is exactly one kit tile. Cells are 8 x 8 tiles (768 m).
import { compileLayout, createFloatingOrigin, migrate, tileSeed } from '../../vendor/extensions/world-layout/index.js';

export const WORLD_GRID = Object.freeze({ tile: 96, cell: 768, tileAnchor: Object.freeze([-48, -48]), cellAnchor: Object.freeze([-432, -432]) });
export const WORLDS = Object.freeze(['legacy', 'solvarra']);
export const METRO_CORE = 'S1';
const TILE_STAGE = 0; // stage 0: the base city pass. Later passes (props, traffic, ...) take their own stage numbers.

export function worldFrom(params) {
  const world = params.get('world');
  return WORLDS.includes(world) ? world : 'legacy';
}

/** Axis-aligned bounds of a city tile (expanded map) or chunk (core map). */
export function cityTileBounds(city, tile) {
  if (Number.isFinite(tile.minX)) return { minX: tile.minX, maxX: tile.maxX, minZ: tile.minZ, maxZ: tile.maxZ };
  const { pitch, chunkSize } = city.grid, size = pitch * chunkSize, origin = city.coordinates[0];
  const minX = origin + tile.column * size, minZ = origin + tile.row * size;
  return { minX, maxX: minX + size, minZ, maxZ: minZ + size };
}

/** Half-width of the square that holds every tile of the city, rounded out to whole kit tiles. */
export function cityExtent(city) {
  let e = 0;
  for (const tile of city.tiles ?? city.chunks) {
    const b = cityTileBounds(city, tile);
    e = Math.max(e, -b.minX, b.maxX, -b.minZ, b.maxZ);
  }
  const half = WORLD_GRID.tile / 2;
  return Math.ceil((e - half) / WORLD_GRID.tile) * WORLD_GRID.tile + half;
}

/** The legacy layout: one section (the metro core) whose single district is the square today's city occupies. */
export function legacyLayoutDoc(city) {
  const e = cityExtent(city), square = [[-e, -e], [e, -e], [e, e], [-e, e]];
  return migrate({
    note: 'Generated from the legacy city: one section, one district, no macro network.',
    bounds: { minX: -e, maxX: e, minZ: -e, maxZ: e },
    land: [{ id: 'legacy-land', kind: 'mainland', poly: square }],
    sections: [{ id: METRO_CORE, name: 'Metro Core', order: 1 }],
    districts: [{ id: 'legacy-c2', name: 'Legacy core', section: METRO_CORE, poly: square }],
  }, { grid: WORLD_GRID, seed: city.seed });
}

/** A macro document (unversioned v1, or world-layout/1) brought into the game's grid and seed. */
export function solvarraLayoutDoc(json, city) {
  return migrate(json, { grid: WORLD_GRID, seed: city.seed });
}

/**
 * The world around a generated city. Read-only: `tile(t)` answers which kit tile and section a city tile is, and
 * which seed later passes use for it. `origin` is the floating origin; today's city lies inside one rebase threshold
 * of (0, 0), so it never shifts (asserted here, so a larger city cannot slip past without rebase consumers).
 */
export function createWorld(city, doc, { name = doc.source ? 'solvarra' : 'legacy' } = {}) {
  const layout = compileLayout(doc);
  const { grid } = layout;
  const byTile = new Map(), byKey = new Map(), sections = {};
  for (const tile of city.tiles ?? city.chunks) {
    const b = cityTileBounds(city, tile);
    const [i, j] = grid.tileOf((b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2);
    const [x0, z0, x1, z1] = grid.tileBounds(i, j);
    if (x0 !== b.minX || x1 !== b.maxX || z0 !== b.minZ || z1 !== b.maxZ) {
      throw new Error(`world: city tile [${b.minX}, ${b.minZ}] is not aligned with kit tile ${i},${j}`);
    }
    const section = layout.tileOwner(i, j);
    const info = Object.freeze({ i, j, key: grid.tileKey(i, j), cell: grid.cellOfTile(i, j), section,
      seed: tileSeed(layout.doc.seed, section, i, j, TILE_STAGE) });
    if (byKey.has(info.key)) throw new Error(`world: two city tiles map to kit tile ${info.key}`);
    byTile.set(tile, info);
    byKey.set(info.key, info);
    sections[section] = (sections[section] ?? 0) + 1;
  }
  const origin = createFloatingOrigin({ step: WORLD_GRID.cell, threshold: 2 * WORLD_GRID.cell });
  const reach = cityExtent(city);
  if (reach >= origin.threshold) throw new Error(`world: the city reaches ${reach} m, past the ${origin.threshold} m rebase threshold`);
  return {
    name, layout, origin, grid,
    tile: tile => byTile.get(tile),
    tileAt: (i, j) => byKey.get(grid.tileKey(i, j)),
    sectionAt: (x, z) => layout.sectionAt(x, z),
    districtAt: (x, z) => layout.districtAt(x, z)?.id ?? null,
    inspect: () => ({ name, schema: layout.doc.schema, seed: layout.doc.seed, bounds: layout.doc.bounds,
      sections: layout.doc.sections.map(s => s.id), cityTiles: byTile.size, tilesBySection: { ...sections },
      origin: origin.origin, rebases: origin.rebases }),
  };
}
