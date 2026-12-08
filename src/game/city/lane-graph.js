import { LEGACY_SCALE } from './scale.js';

const { centreShare, speed: SPEED } = LEGACY_SCALE.lanes;

// Coordinates use metres on the XZ plane, with right-hand traffic. A lane edge
// ends at the intersection boundary; a connector crosses to the next lane.
export function createLaneGraph(coordinates, roadWidth, options = {}) {
  const halfRoad = roadWidth / 2;
  const laneOffset = roadWidth * centreShare;
  const arterial = coordinates[Math.floor(coordinates.length / 2)];
  const intersections = [];
  const nodes = [];
  const edges = [];
  const spawns = [];

  const grid = (options.z ?? coordinates).map((z, row) => (options.x ?? coordinates).map((x, column) => {
    const intersection = { id: `i:${row - (options.offsetZ ?? 0)}:${column - (options.offsetX ?? 0)}`, x, z, incoming: [], outgoing: [] };
    intersections.push(intersection);
    return intersection;
  }));
  const lanes = new Map();

  function addLane(from, to) {
    const dx = Math.sign(to.x - from.x);
    const dz = Math.sign(to.z - from.z);
    const x = from.x - dz * laneOffset;
    const z = from.z + dx * laneOffset;
    const id = `lane:${from.id}:${to.id}`;
    const start = { id: `${id}:start`, x: x + dx * halfRoad, z: z + dz * halfRoad, intersection: from.id };
    const end = {
      id: `${id}:end`, x: to.x - dz * laneOffset - dx * halfRoad,
      z: to.z + dx * laneOffset - dz * halfRoad, intersection: to.id,
    };
    const onArterial = (from.x === arterial && to.x === arterial) || (from.z === arterial && to.z === arterial);
    const speedLimit = onArterial ? SPEED.arterial : SPEED.local;
    const edge = { id, kind: 'lane', from: start.id, to: end.id, direction: [dx, dz], speedLimit };
    if (options.district) edge.district = options.district({ x: (from.x + to.x) / 2, z: (from.z + to.z) / 2 });
    nodes.push(start, end);
    edges.push(edge);
    lanes.set(id, { edge, start, end });
    from.outgoing.push(id);
    to.incoming.push(id);
    spawns.push({
      lane: id, position: [(start.x + end.x) / 2, 0, (start.z + end.z) / 2], yaw: Math.atan2(dx, dz),
    });
  }

  for (const [row, line] of grid.entries()) {
    for (const [column, intersection] of line.entries()) {
      for (const neighbor of [line[column + 1], grid[row + 1]?.[column]]) {
        if (!neighbor) continue;
        addLane(intersection, neighbor);
        addLane(neighbor, intersection);
      }
    }
  }

  for (const spur of options.spurs ?? []) {
    let previous = grid[spur.end < 0 ? 0 : grid.length - 1].find(i => i.x === spur.columnX);
    for (const [index, z] of spur.z.entries()) {
      const intersection = { id: `i:access:${spur.end}:${index}`, x: spur.columnX, z, incoming: [], outgoing: [],
        mode: 'yield', turnaround: index === spur.z.length - 1 };
      intersections.push(intersection);
      addLane(previous, intersection);
      addLane(intersection, previous);
      for (const id of [intersection.incoming[0], intersection.outgoing[0]]) {
        Object.assign(lanes.get(id).edge, { speedLimit: SPEED.feeder, walkable: false, type: 'feeder' });
      }
      previous = intersection;
    }
  }

  for (const intersection of intersections) {
    for (const incoming of intersection.incoming) {
      const { edge: entry, end } = lanes.get(incoming);
      const [dx, dz] = entry.direction;
      for (const outgoing of intersection.outgoing) {
        const { edge: exit, start } = lanes.get(outgoing);
        const [ex, ez] = exit.direction;
        const uTurn = dx === -ex && dz === -ez;
        if (uTurn && !intersection.turnaround) continue;
        const cross = dx * ez - dz * ex;
        const turn = uTurn ? 'left' : cross === 0 ? 'straight' : cross > 0 ? 'right' : 'left';
        const control = uTurn ? [intersection.x + dx * 6, intersection.z + dz * 6]
          : dx === 0 ? [end.x, start.z] : [start.x, end.z];
        edges.push({
          id: `turn:${incoming}:${outgoing}`, kind: 'connector', from: end.id, to: start.id,
          intersection: intersection.id, turn, uTurn, speedLimit: turn === 'straight' ? Math.min(entry.speedLimit, exit.speedLimit) : SPEED.turn,
          path: turn === 'straight' ? [[end.x, end.z], [start.x, start.z]] : [[end.x, end.z], control, [start.x, start.z]],
        });
      }
    }
  }

  return { graph: { nodes, edges, intersections }, spawns };
}
