import { chooseModel, DEFAULT_MODEL, PARKING_WEIGHTS, parkingPaints, vehicleModel } from './catalog.js';
import { batchVehicles } from './vehicle-batches.js';
import { districtAt } from '../city/districts.js';

const VIEW_RADIUS = { HIGH: 68, MEDIUM: 56, LOW: 44, MINIMAL: 34 };
const CLOSE = batchVehicles ? { HIGH: 5.5, MEDIUM: 4.5, LOW: 3.25, MINIMAL: 0 }
  : { HIGH: 7, MEDIUM: 5, LOW: 3.5, MINIMAL: 0 };
const NEAR = batchVehicles ? { HIGH: 23, MEDIUM: 17, LOW: 11, MINIMAL: 7 }
  : { HIGH: 30, MEDIUM: 22, LOW: 14, MINIMAL: 8 };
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
    const modelId = { suburbs: 'mote_hatch', docks: 'tolvan_box', industrial: 'halden_suv', park: DEFAULT_MODEL }[district];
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

export function visualLOD(distance, quality, { occupied = false, currentLOD, limit = VIEW_RADIUS[quality] } = {}) {
  if (occupied) return 0;
  if (distance >= limit) return null;
  if (CLOSE[quality] && distance < CLOSE[quality] + (currentLOD === 0 ? 1.5 : 0)) return 0;
  return distance < NEAR[quality] + (currentLOD === 1 ? 3 : 0) ? 1 : 2;
}

// A street-parked car only needs a physics body where something can touch it soon: a moving car closes this in well under a second.
const PARKED_NEAR = { HIGH: 30, MEDIUM: 24, LOW: 18, MINIMAL: 14 };
// A street-parked car beyond this distance is drawn as an instanced far silhouette (game/parking/far-cars.js) instead of a model.
const FAR_FROM = { HIGH: 12, MEDIUM: 9, LOW: 8, MINIMAL: 6 };
export function vehicleLOD({ distance, quality, occupied, parked, moving, currentTier, currentLOD, currentFar }) {
  const reach = parked ? PARKED_NEAR[quality] ?? 24 : 35;
  const near = distance < (currentTier === 'minimal' ? reach * 0.8 : reach);
  const real = visualLOD(distance, quality, { occupied, currentLOD });
  const far = parked && !occupied && real !== null && real > 0 && distance >= (FAR_FROM[quality] ?? 14) - (currentFar ? 2 : 0);
  const tier = occupied ? (quality === 'HIGH' ? 'high' : 'medium') : moving || near ? 'low' : 'minimal';
  return far ? { tier, mesh: 'far', real } : { tier, mesh: real };
}
