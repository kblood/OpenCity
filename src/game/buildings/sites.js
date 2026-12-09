// B9 building sites: which kit archetype stands on which legacy lot, and how a site replaces what the generator put there.
// Pure (no three.js): the city object goes in, the same city comes out with the generic buildings, trees and props on each
// site removed, the kit's shell boxes added to the tiles' `structures` (one instanced batch, the same colliders), and
// `city.buildingSites` listing the placed descriptors for the view and the runtime.
//
// The lots follow W0 ("keep using the legacy lots"): gas station and motel in Alderbank (suburbs), the safehouse garage and
// the parking garage in Ledger Heights (downtown), the lock-ups and the warehouse garage in Cinderworks (industrial). B9-2
// adds the plaza's storefront row, whose units take over C8's kiosks (`city.replacedKiosks`).
import { createNamer, createShell, generate, hashId, lotTransform, placeDescriptor, seeded } from '../../vendor/extensions/buildings/index.js';
import { kitSite } from '../../vendor/extensions/facades/kit.js';
import { economyLocations, fittingRooms } from '../economy/locations.js';
import { CLOSE_HOUR, OPEN_HOUR } from '../economy/store-logic.js';

const EAST = Math.PI / 2, WEST = -Math.PI / 2, SOUTH = 0, NORTH = Math.PI;

/**
 * The plaza row's units, west to east along the row (lot +x is world -x: the row faces the plaza, to -z). Each takes over
 * one C8 kiosk and is built round that kiosk's economy origin, so the counter hit boxes and C16's fitting rooms line up:
 * the market counter at the origin, the armory counter 1.03 m behind it, the fitting spots where `fittingRooms` puts
 * them, facing a mirror partition behind C16's mirror plane (the mirror camera clips everything 1.62 m past the origin,
 * see economy/outfitters.js). `lines` are the party walls in lot x.
 */
const MIRROR_CLIP = 1.62;
export const PLAZA_ROW = {
  lines: [-14.2, -7.0, -0.6, 7.4, 14.2],
  depth: 9.4,
  units: [
    { id: 'armory', type: 'gun-store', name: 'Latch & Lead', accent: '#5b3e31', counter: 1.03, hours: { open: OPEN_HOUR, close: CLOSE_HOUR } },
    { id: 'barber', type: 'barber', name: 'Brass Comb Barbers', accent: '#2f5a6e', fitting: true, hours: { always: true } },
    { id: 'store', type: 'convenience', name: 'Wren Corner Market', accent: '#3f7a6c', counter: 0, hours: { always: true } },
    { id: 'outfitter', type: 'clothing', name: 'Thread & Tack', accent: '#5a4a6a', fitting: true, hours: { always: true } },
  ],
};

/**
 * The plaza row's unit specs in lot space, from the economy origins (world) and the lot. R7-6: the real city passes its own
 * `locations` (origins by unit id, placed from the row, not the other way round) and `lines` (real frontages).
 */
export function plazaRowUnits(city, lot, { locations = economyLocations(city), lines = PLAZA_ROW.lines } = {}) {
  const t = lotTransform(lot);
  return PLAZA_ROW.units.map(({ id, counter, fitting, ...unit }, i) => {
    const origin = locations[id];
    const [door] = t.local(origin);
    const at = dz => t.local([origin[0], origin[1], origin[2] + dz])[2];
    return { ...unit, id, from: lines[i], to: lines[i + 1], door: Math.round(door * 1000) / 1000,
      anchor: at(fitting ? fittingRooms[id].spot[2] : counter), ...(fitting ? { mirror: at(MIRROR_CLIP) } : {}), slot: { kiosk: id } };
  });
}

/**
 * Sites. `block` is [row, column] in the legacy grid (negative and > 5 are the expanded districts); `offset` moves the lot
 * centre from the block centre (metres, world axes); `yaw` turns lot +z (the street side) to the street; `kerbs` add
 * driveway ramps over the kerb ([local x, local z of the island edge, width]).
 */
export const SITES = Object.freeze([
  { id: 'wren-garage', archetype: 'safehouse-garage', block: [2, 2], offset: [-7.775, -8.6], yaw: WEST, name: 'Wren Flat Garage',
    options: { label: 'Wren Flat' }, kerbs: [[-3.4, 10.225, 6]] },
  { id: 'cinder-lockups', archetype: 'lockup-garage', block: [-1, 0], offset: [-8.5, 13.2], yaw: SOUTH, options: { units: 4, slotsPerUnit: 1, price: 7500 },
    kerbs: [[0, 4.8, 13.4]] },
  { id: 'cinder-warehouse', archetype: 'garage-warehouse', block: [-1, 0], offset: [7.5, 10.2], yaw: SOUTH,
    options: { tiers: [{ slots: 4, price: 45000 }, { slots: 8, price: 30000 }] }, kerbs: [[0, 7.8, 6.4]] },
  { id: 'heron-fuel', archetype: 'gas-station', block: [1, -1], offset: [0, 0], yaw: EAST },
  { id: 'sawgrass-motel', archetype: 'motel', block: [2, -2], offset: [0, 0], yaw: EAST },
  { id: 'ledger-parking', archetype: 'parking-garage', block: [1, 4], offset: [0, 0], yaw: SOUTH },
  // The plaza's north row: its street face 3.4 m in front of the kiosk origins, the canopy over the plaza paving. Real
  // storeys (5.0 m shop floor, 3.6 m upper); 9.4 m deep, as deep as the plaza allows: B10's east ATM booth stands just
  // behind the armory's back corner. Real shops want 15-25 m (a convenience store 250-400 m2): R7's larger blocks.
  { id: 'plaza-row', archetype: 'storefront-row', block: [3, 3], offset: [0.4, 5.55], yaw: NORTH,
    options: (city, lot) => ({ units: plazaRowUnits(city, lot), depth: PLAZA_ROW.depth }) },
]);

const overlaps = (a, b) => a.min[0] < b.max[0] && a.max[0] > b.min[0] && a.min[1] < b.max[1] && a.max[1] > b.min[1];
const grow = ({ min, max }, by) => ({ min: [min[0] - by, min[1] - by], max: [max[0] + by, max[1] + by] });
const rectOf = ({ x, z, width, depth }) => ({ min: [x - width / 2, z - depth / 2], max: [x + width / 2, z + depth / 2] });
const inside = (rect, x, z) => x >= rect.min[0] && x <= rect.max[0] && z >= rect.min[1] && z <= rect.max[1];

/** A box from the kit → a city structure (world centre, size, pitch/yaw), the format view.js batches and physics collides. */
const structure = ({ at, size, color, yaw = 0, pitch = 0 }, solid, hidden = false) =>
  ({ x: at[0], y: at[1], z: at[2], width: size[0], height: size[1], depth: size[2], color, yaw, pitch, solid, hidden, b9: true });

function findTile(city, x, z) {
  for (const tile of city.tiles ?? []) if (x >= tile.minX && x < tile.maxX && z >= tile.minZ && z < tile.maxZ) return tile;
  return null;
}

/** Generates and places every site. Pure: the same city seed gives the same buildings and names. */
export function planSites(city, sites = SITES) {
  const { pitch, curb } = city.grid;
  const origin = city.coordinates[0];
  const namer = createNamer(seeded(hashId('b9-names') ^ city.seed));
  return sites.map(site => {
    const [row, column] = site.block;
    const bx = origin + (column + 0.5) * pitch, bz = origin + (row + 0.5) * pitch;
    const lot = { x: bx + site.offset[0], y: curb, z: bz + site.offset[1], yaw: site.yaw };
    const random = seeded(hashId(site.id) ^ city.seed);
    const name = site.name ?? namer.name(archetypeNaming(site.archetype));
    const options = typeof site.options === 'function' ? site.options(city, lot) : site.options;
    const descriptor = generate(site.archetype, site.id, { random, name, kerb: curb, ...options });
    const shell = createShell(descriptor);
    for (const [x, edge, width] of site.kerbs ?? []) shell.ramp(x, width, edge, 0, edge + curb * 9, -curb, 0.12, '#a9a69d', { driveway: true });
    const placed = placeDescriptor(descriptor, lot);
    return { ...placed, site: { id: site.id, block: site.block, archetype: site.archetype } };
  });
}

const NAMING = { 'gas-station': 'fuel', motel: 'motel-office', 'parking-garage': 'parking', 'lockup-garage': 'lockup-garage',
  'garage-warehouse': 'garage-warehouse', 'safehouse-garage': 'safehouse-garage' };
const archetypeNaming = archetype => NAMING[archetype] ?? archetype;

/**
 * Applies the sites to a generated city (expanded or core). Removes the generic buildings, trees and district props that the
 * footprints cover, records `block.siteClear` rectangles (street props skip them: driveways stay clear), pushes the shells
 * into the tile structures, and stores `city.buildingSites`. Returns the placed descriptors.
 */
export function applySites(city, sites = SITES) {
  if (city.buildingSites) return city.buildingSites;
  const placed = planSites(city, sites).filter(site => {
    if (!city.tiles) return false; // the 6x6 core map (tests) has no tile structures; sites need the expanded city
    return findTile(city, site.lot.x, site.lot.z) !== null;
  });
  const blocks = [...(city.blocks ?? []), ...(city.districtBlocks ?? [])];
  for (const site of placed) {
    const [row, column] = site.site.block;
    const block = blocks.find(b => b.row === row && b.column === column);
    const area = grow(site.bounds, 0.4);
    if (block) {
      block.buildings = block.buildings.filter(building => !overlaps(rectOf(building), area));
      block.trees = block.trees.filter(tree => !inside(grow(site.bounds, 1.2), tree.x, tree.z));
      if (block.props) block.props = block.props.filter(prop => !inside(grow(site.bounds, 0.6), prop.x, prop.z));
      // Street furniture keeps off the lot and off the driveways in front of it (to the kerb).
      (block.siteClear ??= []).push(grow(site.bounds, 3.2));
    }
    const tile = findTile(city, site.lot.x, site.lot.z);
    // `hidden` boxes are colliders only (a stair side behind an open screen): the city batch skips them. R7-4: a real-size
    // descriptor (one with a facade spec) gives its wall and roof boxes the kit's facade params; legacy shells keep the
    // city's own mapping (city/facades.js structureFacade).
    const facades = site.facade ? kitSite(site).boxes : null;
    site.boxes.forEach((box, i) => {
      const item = structure(box, box.solid !== false, box.hidden === true);
      if (facades) item.facade = facades[i];
      tile.structures.push(item);
    });
    // Solid furniture collides (hidden: the building view draws it in the detail batch with a distance cut).
    for (const detail of site.details) if (detail.solid) tile.structures.push(structure(detail, true, true));
    // Panes collide too, until windows can break (B8 smashables integration).
    for (const pane of site.glass) tile.structures.push(structure({ ...pane, size: [pane.size[0], pane.size[1], Math.max(pane.size[2], 0.08)] }, true, true));
    // A unit that takes over a C8 kiosk: the economy, B10 and C16 skip the kiosk's old boxes, shelves and sign.
    for (const slot of site.businesses) if (slot.kiosk) (city.replacedKiosks ??= new Set()).add(slot.kiosk);
  }
  city.buildingSites = placed;
  return placed;
}

/** Footprints for the map and tests: { id, name, archetype, bounds, height }. */
export const siteFootprints = city => (city.buildingSites ?? []).map(site => ({ id: site.id, name: site.name, archetype: site.archetype,
  bounds: site.bounds, height: site.height }));

/**
 * C15 hook: sites that face water, with the world direction of their water edge. A site entry opts in with
 * `waterfront: '+z' | '-z' | '+x' | '-x'` (lot axes, +z is the street side), so a pier, berth or boathouse (B9-7) can take
 * its edge from the coastline once C15 lands one. None of the B9-1 sites faces water, so this returns [] today.
 */
export function waterfrontSites(city, sites = SITES) {
  const edges = { '+z': [0, 1], '-z': [0, -1], '+x': [1, 0], '-x': [-1, 0] };
  return (city.buildingSites ?? []).flatMap(site => {
    const edge = sites.find(entry => entry.id === site.id)?.waterfront;
    if (!edges[edge]) return [];
    const [lx, lz] = edges[edge], c = Math.cos(site.lot.yaw), s = Math.sin(site.lot.yaw);
    return [{ id: site.id, archetype: site.archetype, bounds: site.bounds, edge, normal: [lx * c + lz * s, -lx * s + lz * c] }];
  });
}
