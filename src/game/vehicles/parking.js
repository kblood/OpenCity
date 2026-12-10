import { chooseModel, DEFAULT_MODEL, PARKING_WEIGHTS, parkingPaints, vehicleModel } from './catalog.js';
import { districtAt } from '../city/districts.js';
import { withLODDetail } from '../lod-detail.js';

// Car levels of detail per quality tier, in metres from the viewer: the full model (LOD0) until `full`, the generated
// LOD1 and LOD2 (the same model with fewer triangles, GameSystems tools/lod) until `lod1` and `lod2`, then an octahedral
// impostor baked from the car itself (vehicle-render/impostors.js) to the city's draw distance (`view`, game/quality.js).
// Each switch holds the current level `HOLD` of the distance longer, and the impostor cross-fades in and out with a dither.
// lodDetail balanced (game/lod-detail.js) hands over to the impostor sooner; the impostors still reach `view`.
export const CAR_LOD = withLODDetail({
  HIGH: { full: 18, lod1: 70, lod2: 120, view: 205 },
  MEDIUM: { full: 14, lod1: 45, lod2: 80, view: 135 },
  LOW: { full: 10, lod1: 24, lod2: 42, view: 88 },
  MINIMAL: { full: 6, lod1: 14, lod2: 26, view: 56 },
}, {
  // balanced: the pre-L1 near ranges for the full and middle meshes, then the merged far level (one ~8k-triangle draw per model,
  // GameSystems vehicle-render mergeFar), then the impostor.
  HIGH: { full: 7, lod1: 22, lod2: 48 },
  MEDIUM: { full: 5, lod1: 16, lod2: 36 },
  LOW: { full: 3.5, lod1: 11, lod2: 24 },
}, 'cars');
const HOLD = 0.08;
const squaredDistance = (a, b) => (a[0] - b[0]) ** 2 + (a[2] - b[2]) ** 2;

export function parkedCars(city, count = 10) {
  const { grid, spawns } = city;
  const curbOffset = grid.roadWidth / 4 - vehicleModel().definition.dimensionsM[0] / 2 - 0.46;
  let seed = city.seed >>> 0;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const candidates = spawns.vehicles.map(({ lane, position: [x, y, z], yaw }) => ({
    lane, yaw, position: [x - Math.cos(yaw) * curbOffset, y, z + Math.sin(yaw) * curbOffset],
    order: random(),
  }));
  candidates.sort((a, b) => squaredDistance(a.position, spawns.player.position) -
    squaredDistance(b.position, spawns.player.position));
  const first = candidates.shift();
  candidates.sort((a, b) => a.order - b.order);
  const paints = parkingPaints(random);
  // Keep the original candidate order and identifiers so older quick saves find the same slots.
  const remaining = PARKING_WEIGHTS.filter(([id]) => id !== DEFAULT_MODEL);
  const cars = [];
  for (const candidate of [first, ...candidates]) {
    if (cars.length >= count) break;
    if (cars.some(car => squaredDistance(car.position, candidate.position) < 30 ** 2)) continue;
    const modelId = cars.length ? chooseModel(remaining.length ? remaining : PARKING_WEIGHTS, random()) : DEFAULT_MODEL;
    if (cars.length && remaining.length) remaining.splice(remaining.findIndex(([id]) => id === modelId), 1);
    const { lane, position: [x, y, z], yaw } = candidate;
    const shift = (vehicleModel(modelId).definition.dimensionsM[0] - vehicleModel().definition.dimensionsM[0]) / 2;
    const position = [x + Math.cos(yaw) * shift, y, z - Math.sin(yaw) * shift];
    cars.push({ id: `aster-${cars.length + 1}`, lane, position, yaw, modelId, paint: paints[cars.length % paints.length],
      slot: cars.length, anchor: [x, y, z] });
  }
  return cars;
}

// Kerb spots are refilled with fresh parked cars while a crime-capable tier keeps stealing them. `max` is the
// population of carjackable parked cars a tier maintains (the city starts with 9), `delay` the mean seconds between
// refills. MINIMAL runs no ambient crime, so its kerbs are never topped up.
export const PARKED_REFILL = Object.freeze({
  HIGH: { max: 9, delay: 45 }, MEDIUM: { max: 9, delay: 75 }, LOW: { max: 7, delay: 120 }, MINIMAL: { max: 0, delay: Infinity },
});
export const REFILL_CLEARANCE = 6.5, REFILL_MIN_DISTANCE = 30;
// Past this a slot counts as unseen even inside the view cone: the street-parking manager (game/parking) refills any slot past its
// hold radius + 12 m (143 m on HIGH), where no car is drawn live, without a view check at all. From the edge of the real city the
// whole city lies inside the cone, and a cone-only rule never refilled (crime-smoke ?world=real: every free slot 440-1180 m away
// was 'visible').
export const REFILL_UNSEEN_DISTANCE = 150;
// Kerb spots a refill can use: the ten starting spots first, then more at the same spacing, so a stolen car left standing
// near its own slot does not stop the city parking a replacement elsewhere.
export const PARKED_SLOT_POOL = 24;

export function districtParking(city, firstId) {
  const found = new Set();
  const result = [];
  const rotation = (city.seed >>> 0) % (city.districtVehicleSpawns?.length || 1);
  const spawns = city.districtVehicleSpawns ?? [];
  for (const spawn of [...spawns.slice(rotation), ...spawns.slice(0, rotation)]) {
    const [x, y, z] = spawn.position;
    const district = districtAt(city, { x, z });
    if (district === 'highway' || district === 'downtown' || found.has(district)) continue;
    found.add(district);
    const { lane, yaw } = spawn;
    // Mallowmere Park is old money: its kerb car is the Linden saloon.
    const modelId = { suburbs: 'mote_hatch', docks: 'tolvan_box', industrial: 'halden_suv', park: 'linden_saloon' }[district];
    const offset = city.grid.roadWidth / 4 - vehicleModel().definition.dimensionsM[0] / 2 - 0.46;
    const anchor = [x - Math.cos(yaw) * offset, y, z + Math.sin(yaw) * offset];
    const i = result.length;
    result.push({ id: `aster-${firstId + i}`, lane, slot: PARKED_SLOT_POOL + i, anchor, modelId,
      paint: ['#53666a', '#ad914b', '#a1493d', '#396c6b'][i], ...placeParked({ anchor, yaw }, modelId) });
  }
  return result;
}

// A fresh kerb car: weighted model and shuffled paint. `placeParked` then shifts it along the kerb so its length fits.
export function freshParked(random) {
  return { modelId: chooseModel(PARKING_WEIGHTS, random()), paint: parkingPaints(random)[0] };
}

export function placeParked({ anchor: [x, y, z], yaw }, modelId) {
  const shift = (vehicleModel(modelId).definition.dimensionsM[0] - vehicleModel().definition.dimensionsM[0]) / 2;
  return { position: [x + Math.cos(yaw) * shift, y, z - Math.sin(yaw) * shift], yaw };
}

/**
 * The level a car is drawn at: 0, 1 or 2 (mesh LODs), 'impostor', or null (beyond `limit`). `currentLOD` is the level
 * drawn now (a mesh level or 'impostor'); it is kept until the distance is `HOLD` past its boundary.
 * `marked`: the car carries paint marks (scrapes, gouges) drawn by the car materials (vehicles/car-materials.js). They live in
 * the full mesh's wear atlas, which the middle mesh has none of, so a marked car keeps its full mesh out to the middle mesh's
 * range and then goes straight to the far level. On the balanced profile the middle mesh starts at 3.5-7 m: a crashed car's
 * scrapes went as the player stepped back from it (M1-E blind review 2).
 */
export function visualLOD(distance, quality, { occupied = false, currentLOD, limit, marked = false } = {}) {
  if (occupied) return 0;
  const lod = CAR_LOD[quality] ?? CAR_LOD.HIGH;
  const view = limit ?? lod.view;
  if (distance >= view + (currentLOD != null ? view * HOLD * 0.5 : 0)) return null;
  const rank = currentLOD === 'impostor' ? 3 : currentLOD ?? -1;
  const bounds = [marked ? lod.lod1 : lod.full, lod.lod1, lod.lod2];
  for (let level = 0; level < 3; level++) {
    // Moving out, the current level holds a little past its boundary; moving in, the next level waits as long.
    const edge = bounds[level] * (rank === level ? 1 + HOLD : rank > level ? 1 - HOLD : 1);
    if (distance < edge) return level;
  }
  return 'impostor';
}

// A street-parked car only needs a physics body where something can touch it soon: a moving car closes this in well under a second.
const PARKED_NEAR = { HIGH: 30, MEDIUM: 24, LOW: 18, MINIMAL: 14 };
export function vehicleLOD({ distance, quality, occupied, parked, moving, currentTier, currentLOD, limit, marked = false }) {
  const reach = parked ? PARKED_NEAR[quality] ?? 24 : 35;
  const near = distance < (currentTier === 'minimal' ? reach * 0.8 : reach);
  const mesh = visualLOD(distance, quality, { occupied, currentLOD, limit, marked });
  const tier = occupied ? (quality === 'HIGH' ? 'high' : 'medium') : moving || near ? 'low' : 'minimal';
  return { tier, mesh };
}
