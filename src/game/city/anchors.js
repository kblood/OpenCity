// R7-8: named anchors. `city.anchors` is a frozen map of named points that resolve in BOTH worlds (?world=legacy and ?world=real),
// so a smoke or the city loop asks for "the market door" or "the quay" and never types a coordinate that only fits one layout.
//
//   anchors['shop-market-door']  { name, position: [x, y, z], yaw, kind, ref? }
//
// position  where a player (kind walk, shore, interior), a car (drive) or a camera (view) stands. Never inside a collider (the unit
//           test checks every anchor in both worlds against the collision layout).
// yaw       the heading to face / drive along (atan2(x, z), the player's convention; 0 faces +z).
// kind      walk   a pavement, plaza or floor spot on foot        drive  a road point, heading along the lane (a car stands here)
//           shore  open ground at the water's edge (not a slab)   swim   a point inside a water body
//           view   a camera eye above the roofs (`look` is the point it frames); exempt from the ground test
// ref       the id the game's own systems use for this place (a business slot id, a lane id, a transit stop id), so a script can
//           ask `__opencityBusiness` for `anchor.ref` without knowing how this world names it.
// look      view only: the point to look at.
//
// The names, and where they exist:
//   spawn, hospital-1                           both worlds
//   fixture-yard                                the origin scenario fixtures offset from (legacy: the plaza block centre; real: the spawn)
//   plaza-centre, plaza-market                  the open plaza in front of the Wren plaza row (legacy: the plaza block; real: the pavement in front of the row)
//   shop-<id>-door / shop-<id>-counter          the plaza row (market, armory, barber, outfitter) and the B10 businesses (gas-1, burger-1, diner-1,
//                                               bank-1, pharmacy-1, liquor-1, pawn-1, corner-1, grocer-1, volt-1, pizza-1)
//   atm-1, atm-2                                the plaza ATMs
//   respray, police-station, home-bay, home-desk the economy's service anchors
//   safehouse, safehouse-bed                    the Wren Flat save phone and cot (the missions' J spots)
//   gas-1-pump-1..4, gas-heron-pump-1..4        a car stands at the pump (drive); gas-heron is the B9 Heron Fuel site
//   garage-wren, garage-lockups, garage-warehouse, garage-ledger, motel-sawgrass   the B9 sites by their legacy ids
//   bus-stop-1..4                               the four bus stops nearest the spawn (walk, on the street before the post, as transit goToStop)
//   downtown-street, midrise-street, suburb-street, corridor-street   a pavement spot per district
//   drive-downtown, drive-midrise, drive-suburb, drive-corridor       a lane spawn per district (drive)
//   quay, beach, lake                           shore spots; swim-bay, swim-lake are inside the water
//   viewpoint-high                              a camera eye above the tallest tower, framing the spawn
//
// The legacy world has no mid-rise district and the real world has no docks or park, so `midrise-street` and `drive-midrise` are a
// second downtown spot in legacy (marked `alias: 'downtown'`); `corridor-*` is the industrial district there.
import transitData from '../transit/data/opencity.transit.json' with { type: 'json' };
import { economyLocations, fittingRooms } from '../economy/locations.js';
import { missionPlaces } from '../missions/places.js';

const CURB = 0.16;
const fwd = yaw => [Math.sin(yaw), Math.cos(yaw)];
const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;
const round = n => Math.round(n * 1000) / 1000;
const mean = list => [list.reduce((s, p) => s + p[0], 0) / list.length, list.reduce((s, p) => s + p[1], 0) / list.length];
const TAU = Math.PI * 2;
const wrap = yaw => { const y = ((yaw + Math.PI) % TAU + TAU) % TAU - Math.PI; return round(y); };
const faceYaw = (from, to) => wrap(Math.atan2(to[0] - from[0], to[2] - from[2]));

// --- where is a point: slab, road, water, bare ground ---------------------------------------------------------------------

/** The slab rectangles ([x0, z0, x1, z1]) a walker stands on, in either world. */
export function slabRects(city) {
  const rects = [];
  const { pitch, roadWidth } = city.grid;
  const island = pitch - roadWidth;
  for (const block of [...city.blocks, ...(city.districtBlocks ?? [])]) {
    if (block.islandPieces) rects.push(...block.islandPieces);
    else rects.push([block.x - island / 2, block.z - island / 2, block.x + island / 2, block.z + island / 2]);
  }
  return rects;
}

/** The road rectangles. Real: the street surfaces. Legacy: the grid's road bands. */
export function roadRects(city) {
  if (city.roadSurfaces) return [...city.roadSurfaces, ...(city.alleySurfaces ?? [])];
  const half = city.grid.roadWidth / 2, { x: xs, z: zs } = city.roadCoordinates;
  const [x0, x1, z0, z1] = [xs[0], xs.at(-1), zs[0], zs.at(-1)];
  return [...xs.map(x => [x - half, z0 - half, x + half, z1 + half]), ...zs.map(z => [x0 - half, z - half, x1 + half, z + half])];
}

const inRect = (r, x, z, e = 0) => x >= r[0] - e && x <= r[2] + e && z >= r[1] - e && z <= r[3] + e;

/** 'water' | 'slab' | 'road' | 'ground' | 'outside'. Cached per city (the rect lists are big in the real world). */
export function surfaceAt(city, x, z) {
  const ctx = surfaceContext(city);
  if (Math.abs(x) > city.cityEdge || Math.abs(z) > city.cityEdge) return 'outside';
  for (const hole of city.water?.holes ?? []) if (x > hole.min[0] && x < hole.max[0] && z > hole.min[1] && z < hole.max[1]) return 'water';
  if (ctx.slabs(x, z)) return 'slab';
  if (ctx.roads(x, z)) return 'road';
  return 'ground';
}

const contexts = new WeakMap();
function surfaceContext(city) {
  if (contexts.has(city)) return contexts.get(city);
  const index = rects => {
    const cell = 64, map = new Map();
    for (const r of rects) for (let i = Math.floor(r[0] / cell); i <= Math.floor(r[2] / cell); i++) for (let j = Math.floor(r[1] / cell); j <= Math.floor(r[3] / cell); j++) {
      const key = `${i},${j}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(r);
    }
    return (x, z) => (map.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`) ?? []).some(r => inRect(r, x, z, 1e-6));
  };
  const ctx = { slabs: index(slabRects(city)), roads: index(roadRects(city)) };
  contexts.set(city, ctx);
  return ctx;
}

// --- helpers over a city's data ---------------------------------------------------------------------------------------------

const siteOf = (city, legacyId) => {
  const id = city.requests?.sites?.resolved?.[legacyId] ?? legacyId;
  return (city.buildingSites ?? city.sites ?? []).find(site => site.id === id) ?? null;
};
const allSlots = city => {
  const seen = new Set(), out = [];
  for (const slot of [...(city.buildingSites ?? []).flatMap(site => site.businesses ?? []), ...(city.businessLots?.slots ?? [])]) {
    if (!seen.has(slot.id)) { seen.add(slot.id); out.push(slot); }
  }
  return out;
};
/** The slot a LOT_PLAN request id (gas-1, corner-1 ...) names in this world. */
const lotSlot = (city, id, slots) => {
  const resolved = city.requests?.businesses?.resolved?.[id];
  if (resolved) return slots.find(slot => slot.id === resolved) ?? null;
  return slots.find(slot => slot.id.startsWith(`${id}:`) && !slot.kiosk) ?? null;
};
/** A slot with a door: the slot itself, or (a fuel slot has none) its building's store slot. */
const withDoor = (slot, slots) => slot?.entrances?.length ? slot
  : slots.find(other => other.building === slot?.building && other.entrances?.length) ?? null;

function nearest(points, to, filter = () => true) {
  let best = null, bestD = Infinity;
  for (const p of points) {
    if (!filter(p)) continue;
    const d = dist2(p.position ? [p.position[0], p.position[2]] : p.at, to);
    if (d < bestD) { best = p; bestD = d; }
  }
  return best;
}

// --- the builder ------------------------------------------------------------------------------------------------------------

/** Builds the anchors of a generated city (legacy with sites and business lots applied, or real). Frozen. */
export function buildAnchors(city) {
  const anchors = {};
  const put = (name, kind, position, yaw = 0, extra = {}) => {
    if (anchors[name]) throw new Error(`duplicate anchor ${name}`);
    anchors[name] = Object.freeze({ name, kind, position: Object.freeze(position.map(round)), yaw: wrap(yaw), ...extra });
  };
  const real = Boolean(city.real);
  const heightAt = (x, z) => ['slab'].includes(surfaceAt(city, x, z)) ? CURB : 0;
  const locations = economyLocations(city);
  const slots = allSlots(city);

  // spawn and hospital
  put('spawn', 'walk', city.spawns.player.position, city.spawns.player.yaw ?? 0);
  // The fixture yard: the origin the scenario fixtures and the animal smokes offset from (legacy: the plaza block centre; real: the spawn).
  {
    const plaza = city.blocks.find(block => block.plaza);
    put('fixture-yard', 'walk', plaza ? [plaza.x, 0.16, plaza.z] : city.spawns.player.position, 0);
  }
  const hospital = city.spawns.hospitals[0];
  if (hospital) put('hospital-1', 'walk', hospital.position, hospital.yaw ?? 0);

  // plaza: legacy has the plaza block; real has the plaza row's frontage (city.plaza)
  const row = siteOf(city, 'plaza-row');
  const doorOf = slot => slot?.entrances?.[0];
  /** The unit vector pointing out of a shop's door. The plaza row's door yaw points inward, so the geometry decides: from the till or the
   *  floor centre to the door, snapped to the nearest axis (every door is axis-aligned). */
  const outward = (slot, door) => {
    const inside = slot.counters?.[0]?.position ?? slot.interior?.center ?? slot.staff?.[0]?.position ?? slot.queue?.[0];
    if (!inside) return fwd(door.yaw);
    const dx = door.position[0] - inside[0], dz = door.position[2] - inside[2];
    return Math.abs(dx) > Math.abs(dz) ? [Math.sign(dx), 0] : [0, Math.sign(dz)];
  };
  const unitSlot = id => slots.find(slot => slot.kiosk === id && slot.building === row?.id) ?? slots.find(slot => slot.kiosk === id);
  const market = unitSlot('store');
  const marketDoor = doorOf(market);
  if (marketDoor) {
    const out = outward(market, marketDoor);
    const outYaw = Math.atan2(out[0], out[1]);
    const centre = real
      ? [marketDoor.position[0] + out[0] * 9, marketDoor.position[2] + out[1] * 9]
      : (() => { const b = city.blocks.find(block => block.plaza); return [b.x, b.z]; })();
    put('plaza-centre', 'walk', [centre[0], CURB, centre[1]], outYaw + Math.PI);
    put('plaza-market', 'walk', [marketDoor.position[0] + out[0] * 6, CURB, marketDoor.position[2] + out[1] * 6], outYaw + Math.PI, { ref: market.id });
  }

  // shops: a door (1.5 m outside, facing it) and a counter (the first customer spot in front of the till) per slot
  const shop = (name, slot) => {
    const entry = withDoor(slot, slots);
    const door = doorOf(entry);
    if (!door) return;
    const out = outward(entry, door);
    put(`shop-${name}-door`, 'walk', [door.position[0] + out[0] * 1.5, CURB, door.position[2] + out[1] * 1.5], Math.atan2(out[0], out[1]) + Math.PI, { ref: entry.id });
    const counter = entry.counters?.[0];
    if (counter) {
      const stand = entry.queue?.[0] ?? [counter.position[0] + out[0] * 1.3, CURB, counter.position[2] + out[1] * 1.3];
      put(`shop-${name}-counter`, 'walk', [stand[0], CURB, stand[2]], faceYaw(stand, counter.position), { ref: entry.id });
    }
  };
  for (const [name, id] of [['market', 'store'], ['armory', 'armory'], ['barber', 'barber'], ['outfitter', 'outfitter']]) {
    shop(name, unitSlot(id));
    // the barber and the outfitter have no till: their service spot is the C16 fitting spot in front of the mirror
    const room = fittingRooms[id], origin = locations[id];
    if (room && origin && !anchors[`shop-${name}-counter`]) put(`shop-${name}-counter`, 'walk', [origin[0] + room.spot[0], CURB, origin[2] + room.spot[2]], 0, { ref: unitSlot(id)?.id });
  }
  for (const id of ['gas-1', 'burger-1', 'diner-1', 'bank-1', 'pharmacy-1', 'liquor-1', 'pawn-1', 'corner-1', 'grocer-1', 'volt-1', 'pizza-1']) {
    const slot = lotSlot(city, id, slots);
    if (slot) shop(id, slot);
  }

  // ATMs: a booth faces -z, the machine on its back wall; stand 1.2 m in front of it
  locations.atms?.forEach((origin, i) => put(`atm-${i + 1}`, 'walk', [origin[0], CURB, origin[2] - 1.2], 0));

  // economy services
  if (locations.respray) put('respray', 'walk', [locations.respray[0], CURB, locations.respray[2] - 3], 0);
  if (locations.station) put('police-station', 'walk', [locations.station.position[0], CURB, locations.station.position[2] - 3], locations.station.yaw ?? 0);
  if (locations.homeBay) put('home-bay', 'drive', [locations.homeBay[0], CURB, locations.homeBay[2]], Math.PI);
  if (locations.homeDesk) put('home-desk', 'walk', [locations.homeDesk[0], CURB, locations.homeDesk[2]], Math.PI);
  // the missions' Wren Flat save phone (J: save or load a slot) and the cot (J: rest six hours)
  {
    const { safehouse, bed } = missionPlaces(city);
    put('safehouse', 'walk', [safehouse.x, CURB, safehouse.z], Math.PI);
    put('safehouse-bed', 'walk', [bed.x, CURB, bed.z], Math.PI);
  }

  // pumps: where a car stands to fuel (the B10 smoke's spot: 2.3 m in front of the pump, 1 m to its right, across the pump's facing)
  const pumps = (name, slot) => {
    const list = (slot?.service ?? []).filter(service => service.kind === 'pump').slice(0, 4);
    list.forEach((pump, i) => {
      const [fx, fz] = fwd(pump.yaw ?? Math.PI), [rx, rz] = [Math.cos(pump.yaw ?? Math.PI), -Math.sin(pump.yaw ?? Math.PI)];
      put(`${name}-pump-${i + 1}`, 'drive', [pump.position[0] + fx * 2.3 + rx, CURB, pump.position[2] + fz * 2.3 + rz], (pump.yaw ?? Math.PI) + Math.PI / 2,
        { ref: `${slot.id}/${pump.id}` });
    });
  };
  pumps('gas-1', lotSlot(city, 'gas-1', slots));
  const heron = siteOf(city, 'heron-fuel');
  pumps('gas-heron', heron?.businesses?.find(slot => slot.type === 'fuel'));

  // garages and the motel, by their legacy site ids
  const garage = (name, id) => {
    const site = siteOf(city, id);
    if (!site) return;
    const g = site.garages?.[0];
    const door = site.doors?.[0];
    let position, yaw;
    if (g?.entry) {
      position = g.entry;
      const d = site.doors?.find(item => item.id === g.door) ?? door;
      yaw = d ? d.yaw + Math.PI : 0;
    } else if (door) {
      const out = fwd(door.yaw);
      position = [door.at[0] + out[0] * 2.5, CURB, door.at[2] + out[1] * 2.5];
      yaw = door.yaw + Math.PI;
    } else {
      const slot = withDoor(site.businesses?.[0], slots), d = doorOf(slot);
      if (d) { const out = outward(slot, d); position = [d.position[0] + out[0] * 2, CURB, d.position[2] + out[1] * 2]; yaw = Math.atan2(out[0], out[1]) + Math.PI; }
      else if (site.spawns?.[0]) { position = site.spawns[0].at; yaw = site.spawns[0].yaw ?? 0; }
    }
    if (position) put(name, 'walk', [position[0], CURB, position[2]], yaw, { ref: site.id });
  };
  garage('garage-wren', 'wren-garage');
  garage('garage-lockups', 'cinder-lockups');
  garage('garage-warehouse', 'cinder-warehouse');
  garage('garage-ledger', 'ledger-parking');
  garage('motel-sawgrass', 'sawgrass-motel');

  // bus stops: the four nearest the spawn, where transit.goToStop puts the player (5 m before the post, in the stop's direction)
  const stops = (real ? city.transitData : transitData).stops.filter(stop => stop.kind === 'bus');
  const here = [city.spawns.player.position[0], city.spawns.player.position[2]];
  [...stops].sort((a, b) => dist2(a.at, here) - dist2(b.at, here)).slice(0, 4).forEach((stop, i) => {
    const dir = stop.dir ?? [1, 0];
    const x = stop.at[0] - dir[0] * 5, z = stop.at[1] - dir[1] * 5;
    put(`bus-stop-${i + 1}`, 'walk', [x, heightAt(x, z), z], Math.atan2(dir[0], dir[1]), { ref: stop.id });
  });

  // districts: a pavement spot and a lane spawn per district, nearest the district's reference point
  const sidewalks = city.spawns.sidewalks, lanes = city.spawns.vehicles;
  const refs = real
    ? Object.fromEntries(city.districts.map(d => [d.id, mean(d.polygon)]))
    : (() => {
      const centre = kind => { const list = (city.districtBlocks ?? []).filter(b => b.district === kind).map(b => [b.x, b.z]); return list.length ? mean(list) : [0, 0]; };
      return { downtown: [0, 0], midrise: [-100, 100], corridor: centre('industrial'), suburb: centre('suburbs') };
    })();
  for (const [id, ref] of Object.entries(refs)) {
    const alias = !real && id === 'midrise' ? { alias: 'downtown' } : {};
    const walk = nearest(sidewalks, ref);
    if (walk) put(`${id}-street`, 'walk', walk.position, walk.yaw, alias);
    const lane = nearest(lanes, ref);
    if (lane) put(`drive-${id}`, 'drive', lane.position, lane.yaw, { ref: lane.lane, ...alias });
  }

  // water
  const water = city.water;
  if (water) {
    const quay = water.quay;
    const holeOf = id => water.holes.find(hole => hole.id === id);
    const bay = holeOf('bay');
    const moleZ = water.mole?.z ?? 0;
    // quay: on the land side of the quay wall, level with the harbour (north of the mole)
    const quayZ = real ? 40 : 40;
    put('quay', 'shore', [quay - 4, 0, quayZ], -Math.PI / 2);
    put('beach', 'shore', [quay - 4, 0, moleZ - 60 - (real ? 0 : 22)], -Math.PI / 2);
    put('swim-bay', 'swim', [quay + 8, water.seaLevel, quayZ], Math.PI / 2);
    const lake = real ? holeOf('lake') : holeOf('pond');
    if (lake) {
      const cz = (lake.min[1] + lake.max[1]) / 2, cx = (lake.min[0] + lake.max[0]) / 2;
      put('lake', 'shore', [lake.min[0] - 4, 0, cz], Math.PI / 2);
      put('swim-lake', 'swim', [cx, real ? water.lake.level : -0.09, cz], 0);
    }
    void bay;
  }

  // a camera eye above the tallest tower, looking at the spawn
  const tallest = real
    ? (city.sites ?? []).filter(site => site.height).sort((a, b) => b.height - a.height)[0]
    : (() => { const l = city.landmarks?.[0]; return l ? { x: l.x, z: l.z, height: Math.max(...l.parts.map(p => p.y + p.height / 2)) } : null; })();
  if (tallest) {
    const tx = tallest.x ?? tallest.lot?.x, tz = tallest.z ?? tallest.lot?.z;
    const [sx, , sz] = city.spawns.player.position;
    const away = Math.hypot(tx - sx, tz - sz) || 1;
    const eye = [tx + (tx - sx) / away * 25, tallest.height + 6, tz + (tz - sz) / away * 25];
    put('viewpoint-high', 'view', eye, faceYaw(eye, [sx, 0, sz]), { look: Object.freeze([sx, 0, sz]) });
  }
  return Object.freeze(anchors);
}

/** Every anchor that breaks the rules: a walker not on a slab or road, a swimmer not in water, a point inside a collider. */
export function anchorProblems(city, layout) {
  const problems = [];
  const boxes = [];
  for (const chunk of layout.chunks) for (const b of chunk.buildings) boxes.push(b);
  for (const anchor of Object.values(city.anchors)) {
    const [x, y, z] = anchor.position;
    if (anchor.kind === 'view') {
      if (insideAny(boxes, x, y, z, 0, 0.3)) problems.push(`${anchor.name}: camera inside a collider`);
      continue;
    }
    const surface = surfaceAt(city, x, z);
    if (anchor.kind === 'swim') { if (surface !== 'water') problems.push(`${anchor.name}: swim anchor on ${surface}`); continue; }
    if (anchor.kind === 'shore') { if (!['slab', 'road', 'ground'].includes(surface)) problems.push(`${anchor.name}: shore anchor on ${surface}`); }
    else if (anchor.kind === 'drive') { if (!['road', 'slab'].includes(surface)) problems.push(`${anchor.name}: drive anchor on ${surface}`); }
    else if (!['slab', 'road'].includes(surface)) problems.push(`${anchor.name}: walk anchor on ${surface} at ${x},${z}`);
    if (insideAny(boxes, x, Math.max(y, 0), z, 1.8, 0.3)) problems.push(`${anchor.name}: inside a collider at ${x},${y},${z}`);
  }
  return problems;
}

/** Is a standing volume (x, y .. y + height, radius) inside any solid box? Handles the yawed boxes (quaternion orientation). */
export function insideAny(boxes, x, y, z, height, radius) {
  for (const { center: [cx, cy, cz], size: [w, h, d], orientation } of boxes) {
    if (y > cy + h / 2 || y + height < cy - h / 2) continue;
    let lx = x - cx, lz = z - cz;
    if (orientation) {
      // rotate the offset by the inverse of the box's yaw (these boxes are yaw-only, pitch 0 in practice)
      const [qx, qy, qz, qw] = orientation;
      const yaw = Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qy * qy + qx * qx));
      const c = Math.cos(yaw), s = Math.sin(yaw);
      [lx, lz] = [lx * c - lz * s, lx * s + lz * c];
    }
    if (Math.abs(lx) < w / 2 + radius && Math.abs(lz) < d / 2 + radius) return true;
  }
  return false;
}
