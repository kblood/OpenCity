import { emergencySites } from '../emergency/config.js';

// All street coordinates are relative to the plaza junction, (0, 0) on the stock map.
export function activityCourses(city) {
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
