// R7-2: the real-profile lane network. The arterial frame (two section-line arterials crossing), and R7-1's district
// generator filling the four quadrants, go through the GameSystems lane-network kit (`buildLaneNetwork`), which lays one
// lane edge per lane of each class's cross-section, picks a control kind per junction and derives the kerb parking runs
// and the walker graph from the same strips. Cross-sections come from REAL_SCALE (scale.js), the one table of dimensions.
//
// This is the graph, not the world: R7-5 puts the buildings, tiles and physics around it. The result has the shape the
// traffic, parking and pedestrian systems already read (`laneGraph`, `spawns.vehicles`) plus `parkingRuns` and `laneGraph.walk`.
import { buildLaneNetwork, districtSeed, layoutDistrict } from '../../vendor/extensions/world-layout/index.js';
import { REAL_SCALE } from './scale.js';

const rect = (x0, z0, x1, z1) => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];

/** The test frame: arterials on x = 0 and z = 0, a district in each quadrant (R7 §3: downtown next to midrise, corridor, suburb). */
export const REAL_FRAME = Object.freeze({
  arterialReach: 560,
  districts: Object.freeze([
    { id: 'downtown', profile: 'downtown', polygon: rect(0, 0, 400, 330) },
    { id: 'midrise', profile: 'midrise', polygon: rect(-400, 0, 0, 330) },
    { id: 'corridor', profile: 'corridor', polygon: rect(-400, -330, 0, 0) },
    { id: 'suburb', profile: 'suburb', polygon: rect(0, -330, 400, 0) },
  ]),
});

const onAxis = (line, tolerance = 1) => line.every(([x]) => Math.abs(x) < tolerance) || line.every(([, z]) => Math.abs(z) < tolerance);

/** The streets of the frame: the two arterials, then every district street that does not run along one. */
export function realStreets({ seed = 1704, frame = REAL_FRAME } = {}) {
  const reach = frame.arterialReach;
  const streets = [{ id: 'arterial.ew', class: 'arterial', line: [[-reach, 0], [reach, 0]] },
    { id: 'arterial.ns', class: 'arterial', line: [[0, -reach], [0, reach]] }];
  const districts = frame.districts.map(d => {
    const layout = layoutDistrict({ polygon: d.polygon, profile: d.profile, seed: districtSeed(seed, 'real', d.id) });
    for (const street of layout.streets) {
      if (onAxis(street.line)) continue;
      streets.push({ id: `${d.id}.${street.id}`, class: street.class, line: street.line });
    }
    return { ...d, layout };
  });
  return { streets, districts };
}

export function createRealLaneGraph({ seed = 1704, frame = REAL_FRAME } = {}) {
  const { streets, districts } = realStreets({ seed, frame });
  const inside = ({ x, z }) => districts.find(d => x >= d.polygon[0][0] && x <= d.polygon[1][0] && z >= d.polygon[0][1] && z <= d.polygon[2][1])?.id ?? 'arterial';
  const network = buildLaneNetwork({ streets, profiles: REAL_SCALE.streets, district: inside, turnSpeed: 5 });
  const laneGraph = { ...network.graph, walk: network.walk };
  return {
    profile: 'real', seed, streets, districts, network,
    laneGraph, parkingRuns: network.parking,
    spawns: { vehicles: network.spawns },
    bounds: { minX: -frame.arterialReach, maxX: frame.arterialReach, minZ: -frame.arterialReach, maxZ: frame.arterialReach },
  };
}
