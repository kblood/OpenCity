import { emergencySites } from '../emergency/config.js';

// All street coordinates are relative to the plaza junction, (0, 0) on the stock map. The real city has its own courses
// (realActivityCourses below), laid on its downtown streets and mid-rise alleys.
export function activityCourses(city) {
  if (city.real) return realActivityCourses(city);
  const { pitch, curb } = city.grid;
  const center = city.coordinates[Math.floor(city.grid.blocks / 2)];
  const point = (x, z, y = 0) => ({ x: center + x, y, z: center + z });
  const race = (id, name, grid, yaw, offsets, fee, prize) => ({
    id, name, grid,
    yaw, forward: { x: Math.round(Math.sin(yaw)), z: Math.round(Math.cos(yaw)) },
    gates: offsets.map(offset => ({ x: grid.x + Math.round(Math.sin(yaw)) * offset, y: 0,
      z: grid.z + Math.round(Math.cos(yaw)) * offset })),
    fee, prize,
  });
  const races = [
    race('survey-mile', 'Survey Mile', point(.5, -2 * pitch + 11), 0, [31, 76, 122, 164], 35, 185),
    race('foundry-dash', 'Foundry Dash', point(2 * pitch - 11, -pitch + .5), -Math.PI / 2, [32, 82, 130, 170], 55, 260),
  ];
  const jumps = [
    ['glass-cut', 'Glass Cut', pitch + 4, 17, 0],
    ['ledger-rise', 'Ledger Rise', -pitch - 4, -17, Math.PI],
    ['morrow-lip', 'Morrow Lip', -2 * pitch + 4, -pitch - 20, 0],
    ['kite-bridge', 'Kite Bridge', 2 * pitch - 4, pitch + 20, Math.PI],
    ['rail-spur', 'Rail Spur', 2 * pitch + 20, -2 * pitch + 4, -Math.PI / 2],
    ['slate-step', 'Slate Step', -2 * pitch - 20, 2 * pitch - 4, Math.PI / 2],
  ].map(([id, name, x, z, yaw]) => ({
    id, name, ...point(x, z), yaw, width: 3.4, rise: 1.12, length: 5.4,
    forward: { x: Math.round(Math.sin(yaw)), z: Math.round(Math.cos(yaw)) },
  }));
  // The atlas tabs are tucked into the cross alleys. Their coordinates stay outside the generated building envelopes.
  const skip = new Set(['0:0', '0:3', '0:5', '1:1', '1:4', '2:2', '2:5', '3:0', '3:3', '4:1', '4:4', '5:2']);
  const finds = city.blocks.filter(({ row, column, plaza }) => !plaza && !skip.has(`${row}:${column}`))
    .map(({ x, z, row, column }) => ({
      id: `atlas-${row}-${column}`, x: x + (row % 2 ? 11 : -11), y: curb, z,
    }));

  const fare = (name, x, start, end, reverse = false, horizontal = false) => {
    const side = reverse ? 1 : -1;
    const road = (along, lateral, y) => horizontal ? point(along, x - lateral, y) : point(x + lateral, along, y);
    return { name, pickup: road(start, 4.1 * side, 0), hailer: road(start, 7.3 * side, curb),
      drop: road(end, 4.1 * side, 0),
      yaw: (horizontal ? Math.PI / 2 : 0) + (reverse ? Math.PI : 0) };
  };
  const fares = [
    fare('Cinder Walk', 0, 29, pitch + 23),
    fare('Alder Steps', 0, pitch + 29, 2 * pitch + 22),
    fare('Mason Row', 0, 2 * pitch + 22, pitch + 19, true),
    fare('Channelside', 0, pitch + 14, -19, true),
    fare('Fletch Court', pitch, 26, pitch + 30, false, true),
    fare('North Ledger', -pitch, 26, -pitch - 14, true, true),
    fare('Rook Terrace', -pitch, -pitch - 23, 18),
    fare('Hearth End', pitch, -pitch - 27, -21),
  ];
  return { races, jumps, finds, fares, emergency: emergencySites(city) };
}

export function rampProgress(ramp, position) {
  const x = position[0] - ramp.x, z = position[2] - ramp.z;
  return { along: x * ramp.forward.x + z * ramp.forward.z,
    side: Math.abs(x * ramp.forward.z - z * ramp.forward.x) };
}

// --- the real city ------------------------------------------------------------------------------------------------------------
// Same kinds and the same rules as the legacy courses, on the real street network (city.network links, city.laneGraph lanes):
//   races  a straight run along a downtown street through one junction; the grid stands 3.5 m left of the lane, so the two rivals
//          (life.spawnRaceDrivers looks 3.5 m to the grid's right) take the lane itself; gates at the legacy distances
//   jumps  a ramp in the middle of a lane, half a block from either junction (31 m run-up, room to land)
//   finds  two atlas tabs in every mid-rise service alley, a third and two thirds along it (walked into along the alley)
//   fares  a chain along each inner downtown street, both ways: picked up 60 % along a block, dropped half way along the next,
//          and the next fare hails 11 m further on, so a cab that drops a fare is first in line for the next one
const FARE_NAMES = [['Cinder', 'Alder', 'Mason', 'Fletch', 'Rook', 'Hearth', 'Ledger', 'Wren'], ['Walk', 'Steps', 'Row', 'Court', 'Terrace', 'End']];

/** A street's lanes in travel order (`f`: along its line, `b`: against it), one per link: { a, b, length, forward, yaw, link }. */
function laneRun(city, street, way) {
  const lanes = new Map(city.laneGraph.edges.filter(edge => edge.kind === 'lane').map(edge => [edge.id, edge]));
  const [a] = city.streets.find(item => item.id === street).line;
  const links = city.network.links.filter(link => link.street === street)
    .sort((p, q) => Math.hypot(p.line[0][0] - a[0], p.line[0][1] - a[1]) - Math.hypot(q.line[0][0] - a[0], q.line[0][1] - a[1]));
  if (way === 'b') links.reverse();
  return links.map(link => {
    const lane = lanes.get(`lane:${link.id}:${way}0`);
    const [from, to] = [lane.path[0], lane.path.at(-1)];
    const length = Math.hypot(to.x - from.x, to.z - from.z);
    const forward = { x: Math.round((to.x - from.x) / length), z: Math.round((to.z - from.z) / length) };
    return { a: from, b: to, length, forward, yaw: Math.atan2(forward.x, forward.z), link };
  });
}
const at = (lane, t) => ({ x: lane.a.x + (lane.b.x - lane.a.x) * t, y: 0, z: lane.a.z + (lane.b.z - lane.a.z) * t });

function realActivityCourses(city) {
  const round = point => ({ ...point, x: Math.round(point.x * 1000) / 1000, z: Math.round(point.z * 1000) / 1000 });
  const race = (id, name, street, way, index, fee, prize) => {
    const lane = laneRun(city, street, way)[index];
    const { forward, yaw } = lane;
    const start = { x: lane.a.x + forward.x * 4, z: lane.a.z + forward.z * 4 };
    // left of travel is (forward.z, -forward.x): the grid 3.5 m that way, the rivals' lane 3.5 m to its right
    const grid = round({ x: start.x + forward.z * 3.5, y: 0, z: start.z - forward.x * 3.5 });
    return { id, name, grid, yaw, forward,
      gates: [31, 76, 122, 164].map(offset => round({ x: grid.x + forward.x * offset, y: 0, z: grid.z + forward.z * offset })), fee, prize };
  };
  const races = [
    race('survey-mile', 'Survey Mile', 'downtown.v2.0', 'f', 1, 35, 185),
    race('foundry-dash', 'Foundry Dash', 'downtown.u3.0', 'b', 0, 55, 260),
  ];
  const jumps = [
    ['glass-cut', 'Glass Cut', 'downtown.v1.0', 'f'],
    ['ledger-rise', 'Ledger Rise', 'downtown.v1.0', 'b'],
    ['morrow-lip', 'Morrow Lip', 'downtown.v3.0', 'f'],
    ['kite-bridge', 'Kite Bridge', 'downtown.v3.0', 'b'],
    ['rail-spur', 'Rail Spur', 'downtown.u1.0', 'f'],
    ['slate-step', 'Slate Step', 'downtown.u2.0', 'b'],
  ].map(([id, name, street, way]) => {
    const lane = laneRun(city, street, way)[1];
    const { x, z } = round(at(lane, .5));
    return { id, name, x, y: 0, z, yaw: lane.yaw, width: 3.4, rise: 1.12, length: 5.4, forward: lane.forward };
  });
  const finds = (city.alleys ?? []).flatMap(({ id, rect: [x0, z0, x1, z1] }) => {
    const alongX = x1 - x0 >= z1 - z0;
    return [1, 2].map(k => round({ id: `atlas-${id}-${k}`, x: alongX ? x0 + (x1 - x0) * k / 3 : (x0 + x1) / 2, y: 0,
      z: alongX ? (z0 + z1) / 2 : z0 + (z1 - z0) * k / 3 }));
  });
  const fares = [];
  for (const street of ['downtown.v1.0', 'downtown.v2.0', 'downtown.v3.0', 'downtown.u1.0', 'downtown.u2.0', 'downtown.u3.0']) {
    for (const way of ['f', 'b']) {
      const run = laneRun(city, street, way);
      run.forEach((lane, k) => {
        const { forward } = lane, right = { x: -forward.z, z: forward.x };
        const pickup = at(lane, .6);
        // the hailer waits on the pavement: past the kerb on the lane's right, 1.6 m in
        const [cx, cz] = [lane.a.x + right.x * 2, lane.a.z + right.z * 2];
        const rect = city.roadSurfaces.find(r => cx >= r[0] && cx <= r[2] && cz >= r[1] && cz <= r[3]);
        const kerb = rect ? (right.x > 0 ? rect[2] - pickup.x : right.x < 0 ? pickup.x - rect[0] : right.z > 0 ? rect[3] - pickup.z : pickup.z - rect[1]) : 4.1;
        const hailer = { x: pickup.x + right.x * (kerb + 1.6), y: city.grid.curb, z: pickup.z + right.z * (kerb + 1.6) };
        const next = run[k + 1];
        const drop = next ? at(next, .5) : at(lane, (lane.length - 10) / lane.length);
        const index = fares.length;
        fares.push({ name: `${FARE_NAMES[0][index % 8]} ${FARE_NAMES[1][Math.floor(index / 8) % 6]}`,
          pickup: round(pickup), hailer: round(hailer), drop: round(drop), yaw: lane.yaw });
      });
    }
  }
  return { races, jumps, finds, fares, emergency: emergencySites(city) };
}
