// Where the player meets a rail station: the street entrance (a gate kiosk with a lift), the platform spot beside each track,
// and the spot just outside the gate. Derived from the line data and the same entranceOf() the structures use, so a changed
// layout (W0's) moves the kiosk, the platforms and the lift together. Engine-free.
import { createPath } from '../../vendor/extensions/transit/index.js';
import { entranceOf, platformCentre, RAIL } from './structures.js';

const PLATFORM_TOP = RAIL.platformTop; // above the rail level, as drawn by structures.js

export function createStations(net) {
  const stations = new Map();
  for (const line of net.lines) {
    if (line.mode === 'bus' || !line.raw.path) continue;
    const centre = createPath(line.raw.path);
    const track = line.raw.track ?? 1.9;
    for (const id of new Set([...line.raw.stops, ...(line.raw.return ?? [])])) {
      const stop = net.stops.get(id);
      const hit = centre.project(stop.at[0], stop.at[1]);
      const at = centre.at(hit.s, {});
      const right = [-Math.cos(at.yaw), Math.sin(at.yaw)];
      const gate = entranceOf(stop, at, right, line.raw);
      // leg 0 runs on the right-hand track of the centreline, the return leg on the left-hand one
      const platform = [1, -1].map(side => {
        const offset = side * platformCentre(track);
        const toTrack = [-side * right[0], -side * right[1]];
        return { x: at.x + right[0] * offset, y: at.y + PLATFORM_TOP, z: at.z + right[1] * offset, yaw: Math.atan2(toTrack[0], toTrack[1]) };
      });
      const out = gate.distance + 3.4;
      stations.set(id, {
        stop, line: line.id, y: at.y,
        centre: { x: at.x, z: at.z, yaw: at.yaw },
        gate: { x: gate.x, z: gate.z },
        street: { x: at.x + right[0] * gate.side * out, y: 0, z: at.z + right[1] * gate.side * out, yaw: Math.atan2(-right[0] * gate.side, -right[1] * gate.side) },
        platform,
        length: stop.platform ?? 36,
      });
    }
  }
  return stations;
}
