import aster from '../../vendor/vehicles/aster_sedan.vehicle.json' with { type: 'json' };

const PAINT = ['#396c6b', '#a1493d', '#2d4664', '#b08b45', '#d2cec0', '#405643', '#514858', '#353a40'];
const VIEW_RADIUS = { HIGH: 68, MEDIUM: 56, LOW: 44, MINIMAL: 34 };
const squaredDistance = (a, b) => (a[0] - b[0]) ** 2 + (a[2] - b[2]) ** 2;

export function parkedCars(city, count = 10) {
  const { grid, spawns } = city;
  const curbOffset = grid.roadWidth / 4 - aster.dimensionsM[0] / 2 - 0.46;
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
  const paints = PAINT.map(paint => ({ paint, order: random() })).sort((a, b) => a.order - b.order);
  const cars = [];
  for (const candidate of [first, ...candidates]) {
    if (cars.length >= count) break;
    if (cars.some(car => squaredDistance(car.position, candidate.position) < 30 ** 2)) continue;
    const { lane, position, yaw } = candidate;
    cars.push({ id: `aster-${cars.length + 1}`, lane, position, yaw, paint: paints[cars.length % paints.length].paint });
  }
  return cars;
}

export function vehicleLOD({ distance, quality, occupied, moving, currentTier }) {
  const near = distance < (currentTier === 'minimal' ? 28 : 35);
  return {
    tier: occupied ? (quality === 'HIGH' ? 'high' : 'medium') : moving || near ? 'low' : 'minimal',
    mesh: occupied || distance < VIEW_RADIUS[quality] ?
      (quality === 'HIGH' && (occupied || distance < 13) ? 'high' : 'low') : null,
  };
}
