// Coordinates use metres on the XZ plane, with right-hand traffic. A lane edge
// ends at the intersection boundary; a connector crosses to the next lane.
export function createLaneGraph(coordinates, roadWidth) {
  const halfRoad = roadWidth / 2;
  const laneOffset = roadWidth / 4;
  const arterial = coordinates[Math.floor(coordinates.length / 2)];
  const intersections = [];
  const nodes = [];
  const edges = [];
  const spawns = [];

  const grid = coordinates.map((z, row) => coordinates.map((x, column) => {
    const intersection = { id: `i:${row}:${column}`, x, z, incoming: [], outgoing: [] };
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
    const speedLimit = onArterial ? 13.9 : 8.3;
    const edge = { id, kind: 'lane', from: start.id, to: end.id, direction: [dx, dz], speedLimit };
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

  for (const intersection of intersections) {
    for (const incoming of intersection.incoming) {
      const { edge: entry, end } = lanes.get(incoming);
      const [dx, dz] = entry.direction;
      for (const outgoing of intersection.outgoing) {
        const { edge: exit, start } = lanes.get(outgoing);
        const [ex, ez] = exit.direction;
        if (dx === -ex && dz === -ez) continue;
        const cross = dx * ez - dz * ex;
        const turn = cross === 0 ? 'straight' : cross > 0 ? 'right' : 'left';
        const control = dx === 0 ? [end.x, start.z] : [start.x, end.z];
        edges.push({
          id: `turn:${incoming}:${outgoing}`, kind: 'connector', from: end.id, to: start.id,
          intersection: intersection.id, turn, speedLimit: turn === 'straight' ? Math.min(entry.speedLimit, exit.speedLimit) : 5,
          path: turn === 'straight' ? [[end.x, end.z], [start.x, start.z]] : [[end.x, end.z], control, [start.x, start.z]],
        });
      }
    }
  }

  return { graph: { nodes, edges, intersections }, spawns };
}
