// OpenCity's own slot sources, built from the city plan: parallel parking on the kerb side of every through lane, nose-in
// bays on the industrial aprons, and the driveways of the suburban houses. Pure and deterministic (city in, same list out).
import { districtAt } from '../city/districts.js';
import { emergencySiteExclusions } from '../emergency/config.js';
import { streetProps } from '../props/layout.js';
import { bayRow, curbRun } from '../../vendor/extensions/parking/index.js';
import { realLotSlots } from './real-slots.js';
import legacyTransit from '../transit/data/opencity.transit.json' with { type: 'json' };

export const CAR_SIZE = Object.freeze([1.9, 4.8]);
// Centre of a parked car, measured from the lane centre line towards the kerb: the lane is 3 m off the road axis, the
// kerb 6 m, so a 1.9 m car 0.3 m off the kerb sits 1.55 m outside the lane line.
export const KERB_OFFSET = 1.55;
// Keep clear of a junction (the lane edge starts at the junction boundary): crosswalk, the turn and a car's room to pull in.
export const JUNCTION_MARGIN = 4.5;
export const HYDRANT_CLEARANCE = 2.3;
export const DRIVEWAY_HALF_WIDTH = 2.1;
// A bus stop keeps its kerb clear: from 16 m before the pole (the bus pulls in) to 14 m past it (it pulls out), and as far
// out from the stop's line as a parked car's centre on that kerb (the far side of the street stays free).
export const BUS_STOP_ZONE = Object.freeze({ before: 16, after: 14, step: 3, reach: 4.5 });

/** Circles along each bus stop's zone: no parked car may stand where the bus pulls in. */
export function busStopExclusions(transit) {
  const list = [];
  for (const stop of transit?.stops ?? []) {
    if (stop.kind !== 'bus') continue;
    const [x, z] = stop.at, [dx, dz] = stop.dir ?? [1, 0];
    for (let along = -BUS_STOP_ZONE.before; along <= BUS_STOP_ZONE.after + 1e-6; along += BUS_STOP_ZONE.step) {
      list.push({ x: x + dx * along, z: z + dz * along, r: BUS_STOP_ZONE.reach, source: 'bus-stop' });
    }
  }
  return list;
}

const laneEdges = city => {
  const nodes = new Map(city.laneGraph.nodes.map(node => [node.id, node]));
  return city.laneGraph.edges.filter(edge => edge.kind === 'lane' && edge.type !== 'feeder' && edge.walkable !== false)
    .map(edge => ({ edge, start: nodes.get(edge.from), end: nodes.get(edge.to) }));
};

/** Circles and rectangles the city itself keeps clear: hydrants, the suburban driveway mouths and the emergency sites. */
export function cityExclusions(city) {
  const list = [];
  // The real profile has no street furniture yet (R7-5 brings it): only the grid city lists hydrants.
  for (const prop of city.grid ? streetProps(city).props : []) {
    if (prop.kind === 'hydrant') list.push({ x: prop.x, z: prop.z, r: HYDRANT_CLEARANCE, fit: true, source: 'hydrant' });
  }
  for (const block of city.blocks ?? []) {
    for (const { mouth: [x, z] } of block.driveways ?? []) {
      list.push({ min: [x - DRIVEWAY_HALF_WIDTH, z - 4.2], max: [x + DRIVEWAY_HALF_WIDTH, z + 4.2], source: 'driveway' });
    }
  }
  list.push(...busStopExclusions(city.real ? city.transitData : legacyTransit));
  list.push(...emergencySiteExclusions(city));
  return list;
}

/**
 * Parallel kerb slots, one run per lane edge on the right-hand (kerb) side of the direction of travel, so a car parks
 * facing the traffic of its own lane. `exclusions` are merged with the city's own. Slot ids are `<lane id>#<n>` and
 * carry `lane`, so traffic can shift off a lane that holds parked cars.
 */
export function kerbSlots(city, exclusions = []) {
  const blocked = [...cityExclusions(city), ...exclusions];
  const slots = [];
  // R7-2: a city with a lane network (the real profile) parks only where its cross-sections have a parking strip: each run
  // is the strip's centre line, already clear of the junctions, so no kerb offset or junction margin is assumed.
  if (city.parkingRuns) {
    for (const run of city.parkingRuns) {
      for (const slot of curbRun({ from: run.from, to: run.to, lateral: 0, margin: 0, sides: [1], size: CAR_SIZE, exclusions: blocked })) {
        slots.push({ id: `${run.id}#${slot.index}`, kind: 'curb', position: slot.position, yaw: slot.yaw, size: CAR_SIZE,
          lane: run.lane, district: run.district ?? 'downtown', public: true });
      }
    }
    return slots;
  }
  for (const { edge, start, end } of laneEdges(city)) {
    const run = curbRun({ from: [start.x, start.z], to: [end.x, end.z], lateral: KERB_OFFSET, margin: JUNCTION_MARGIN,
      sides: [1], size: CAR_SIZE, exclusions: blocked });
    for (const slot of run) {
      const district = districtAt(city, { x: slot.position[0], z: slot.position[2] });
      if (district === 'highway') continue;
      slots.push({ id: `${edge.id}#${slot.index}`, kind: 'curb', position: slot.position, yaw: slot.yaw, size: CAR_SIZE,
        lane: edge.id, district, public: true });
    }
  }
  return slots;
}

/** Aprons (industrial sheds) and driveways (suburban houses): off-street slots that exist wherever the block plan has them. */
export function lotSlots(city) {
  // R7-7a: the real profile reads its sites (house driveways, garage stalls, lot fields), not a block plan
  if (city.real) return realLotSlots(city).map(slot => ({ ...slot, size: CAR_SIZE }));
  const slots = [];
  for (const [index, block] of (city.blocks ?? []).entries()) {
    const district = block.district ?? districtAt(city, block);
    const name = block.id ?? `${block.row},${block.column}`;
    for (const [i, { x, z, end }] of (block.driveways ?? []).entries()) {
      // The strip is 2.8 m wide and 8.8 m long; one car, nose to the street.
      slots.push({ id: `${name}:drive${i}`, kind: 'driveway', position: [x, 0.12, z + end * 1.5], yaw: end > 0 ? 0 : Math.PI,
        size: CAR_SIZE, district, tags: ['driveway'], public: false });
    }
    for (const apron of block.aprons ?? []) {
      const row = bayRow({ origin: [apron.x - apron.width / 2, apron.z - apron.depth / 2], along: [1, 0], into: [0, 1],
        count: Math.floor(apron.width / 3), pitch: apron.width / Math.floor(apron.width / 3), size: CAR_SIZE, head: 'in', y: 0.16 });
      for (const slot of row) {
        slots.push({ id: `${name}:apron${apron.index}:${slot.index}`, kind: 'perpendicular', position: slot.position, yaw: slot.yaw,
          size: CAR_SIZE, district, tags: ['lot'], public: true });
      }
    }
    void index;
  }
  return slots;
}
