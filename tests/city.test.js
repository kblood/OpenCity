import assert from 'node:assert/strict';
import test from 'node:test';
import { cityCollisionLayout, DEFAULT_SEED, generateCity } from '../src/game/city/generate.js';
import { QUALITY, QUALITY_NAMES, qualityLevel } from '../src/game/quality.js';

test('the same seed generates identical city, lane and spawn data', () => {
  const first = generateCity({ seed: DEFAULT_SEED });
  assert.deepEqual(first, generateCity({ seed: DEFAULT_SEED }));
  const second = generateCity({ seed: DEFAULT_SEED + 1 });
  assert.notDeepEqual(first.blocks, second.blocks);
  assert.deepEqual(first.laneGraph, second.laneGraph);
  assert.equal(first.blocks.length, 36);
  assert.equal(first.blocks.filter(block => block.plaza).length, 1);
  assert.equal(first.blocks.flatMap(block => block.buildings).length, 139);
  assert.ok(new Set(first.blocks.flatMap(block => block.buildings.map(building => building.height))).size > 10);
  assert.throws(() => generateCity({ seed: 1.5 }), /seed/);
  assert.throws(() => generateCity({ blocks: 1 }), /blocks per side/);
});

test('city generation is deterministic across small, negative and large safe integer seeds', () => {
  for (const seed of [0, -1, 1, 1704, 0x7fffffff, Number.MAX_SAFE_INTEGER]) {
    const first = generateCity({ seed, blocks: 4 });
    assert.deepEqual(generateCity({ seed, blocks: 4 }), first, `seed ${seed}`);
  }
  const signatures = [0, 1, 2, 1704, 1705].map(seed =>
    JSON.stringify(generateCity({ seed, blocks: 4 }).blocks));
  assert.equal(new Set(signatures).size, signatures.length);
});

function reachable(start, links) {
  const seen = new Set([start]);
  const queue = [start];
  for (const id of queue) {
    for (const next of links.get(id)) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return seen.size;
}

for (const blocks of [2, 5, 6, 12]) {
  test(`the ${blocks}×${blocks} street grid is strongly connected with no dead-end lanes`, () => {
    const { laneGraph: { intersections, nodes, edges }, spawns } = generateCity({ blocks });
    const byId = new Map(nodes.map(node => [node.id, node]));
    const junctions = new Map(intersections.map(intersection => [intersection.id, intersection]));
    const incoming = new Map(nodes.map(node => [node.id, []]));
    const outgoing = new Map(nodes.map(node => [node.id, []]));
    const lanes = edges.filter(edge => edge.kind === 'lane');
    assert.equal(junctions.size, (blocks + 1) ** 2);
    assert.equal(byId.size, nodes.length);
    assert.equal(new Set(edges.map(edge => edge.id)).size, edges.length);
    assert.equal(lanes.length, blocks * (blocks + 1) * 4);
    assert.equal(spawns.vehicles.length, lanes.length);
    for (const edge of edges) {
      assert.ok(edge.speedLimit > 0);
      const start = byId.get(edge.from);
      const end = byId.get(edge.to);
      outgoing.get(edge.from).push(edge.to);
      incoming.get(edge.to).push(edge.from);
      if (edge.kind === 'connector') {
        assert.ok(junctions.has(edge.intersection));
        assert.equal(edge.intersection, start.intersection);
        assert.equal(edge.intersection, end.intersection);
        assert.deepEqual(edge.path[0], [start.x, start.z]);
        assert.deepEqual(edge.path.at(-1), [end.x, end.z]);
      } else {
        const [dx, dz] = edge.direction;
        const intersection = junctions.get(start.intersection);
        assert.equal(Math.sign(end.x - start.x), dx);
        assert.equal(Math.sign(end.z - start.z), dz);
        assert.equal((start.x - intersection.x) * -dz + (start.z - intersection.z) * dx, 3);
      }
    }
    assert.ok(nodes.every(({ id }) => incoming.get(id).length > 0 && outgoing.get(id).length > 0));
    assert.equal(reachable(nodes[0].id, outgoing), nodes.length);
    assert.equal(reachable(nodes[0].id, incoming), nodes.length);
  });
}

test('lane directions, intersection turns and vehicle spawns match the road grid', () => {
  const city = generateCity({ blocks: 6 });
  const { coordinates, grid, laneGraph, spawns } = city;
  const nodes = new Map(laneGraph.nodes.map(node => [node.id, node]));
  const lanes = laneGraph.edges.filter(edge => edge.kind === 'lane');
  const connectors = laneGraph.edges.filter(edge => edge.kind === 'connector');
  const laneById = new Map(lanes.map(edge => [edge.id, edge]));
  const buildings = city.blocks.flatMap(block => block.buildings.map(building => ({
    x: building.x, z: building.z, halfX: building.width / 2, halfZ: building.depth / 2,
  })));
  const close = (a, b) => Math.abs(a - b) < 1e-8;
  const orient = (a, b, c) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
  const intersects = (a, b, c, d) => {
    const abC = orient(a, b, c), abD = orient(a, b, d);
    const cdA = orient(c, d, a), cdB = orient(c, d, b);
    const onSegment = (p, q, r) => Math.abs(orient(p, q, r)) < 1e-8 &&
      r.x >= Math.min(p.x, q.x) - 1e-8 && r.x <= Math.max(p.x, q.x) + 1e-8 &&
      r.z >= Math.min(p.z, q.z) - 1e-8 && r.z <= Math.max(p.z, q.z) + 1e-8;
    return abC * abD < -1e-8 && cdA * cdB < -1e-8 ||
      onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b);
  };
  for (const lane of lanes) {
    const start = nodes.get(lane.from);
    const end = nodes.get(lane.to);
    const [dx, dz] = lane.direction;
    assert.ok(close(Math.hypot(dx, dz), 1));
    assert.ok((dx === 0) !== (dz === 0), `lane ${lane.id} has a cardinal unit direction`);
    assert.ok(dx === 0 ? close(start.x, end.x) : close(start.z, end.z), `lane ${lane.id} is straight`);
  }
  for (let a = 0; a < lanes.length; a++) {
    const first = lanes[a];
    for (let b = a + 1; b < lanes.length; b++) {
      const second = lanes[b];
      assert.equal(intersects(nodes.get(first.from), nodes.get(first.to), nodes.get(second.from), nodes.get(second.to)), false,
        `lane segments ${first.id} and ${second.id} must not overlap`);
    }
  }
  for (const edge of connectors) {
    const incoming = lanes.find(lane => lane.to === edge.from);
    const outgoing = lanes.find(lane => lane.from === edge.to);
    assert.ok(incoming && outgoing, `${edge.id} joins lane endpoints`);
    const [dx, dz] = incoming.direction;
    const [ex, ez] = outgoing.direction;
    assert.ok(dx !== -ex || dz !== -ez, `${edge.id} is not a U-turn`);
    const cross = dx * ez - dz * ex;
    assert.equal(edge.turn, cross === 0 ? 'straight' : cross > 0 ? 'right' : 'left');
    assert.deepEqual(edge.path[0], [nodes.get(edge.from).x, nodes.get(edge.from).z]);
    assert.deepEqual(edge.path.at(-1), [nodes.get(edge.to).x, nodes.get(edge.to).z]);
  }
  assert.equal(spawns.vehicles.length, lanes.length);
  const spawnPositions = new Set();
  for (const spawn of spawns.vehicles) {
    const lane = laneById.get(spawn.lane);
    assert.ok(lane, `spawn references ${spawn.lane}`);
    const [x, y, z] = spawn.position;
    const [dx, dz] = lane.direction;
    assert.equal(y, 0);
    assert.ok(close(spawn.yaw, Math.atan2(...lane.direction)));
    const roadOffset = Math.min(...coordinates.map(value => Math.abs((dx === 0 ? x : z) - value)));
    assert.ok(roadOffset <= grid.roadWidth / 2, `vehicle spawn (${x}, ${z}) is in the road grid`);
    assert.ok(!buildings.some(box => Math.abs(x - box.x) < box.halfX && Math.abs(z - box.z) < box.halfZ),
      `vehicle spawn (${x}, ${z}) is outside buildings`);
    const key = `${x.toFixed(5)},${z.toFixed(5)}`;
    assert.ok(!spawnPositions.has(key), `vehicle spawn ${key} is unique`);
    spawnPositions.add(key);
  }
  for (const { position: [x, , z] } of spawns.sidewalks) {
    assert.ok(!buildings.some(box => Math.abs(x - box.x) < box.halfX && Math.abs(z - box.z) < box.halfZ),
      `sidewalk spawn (${x}, ${z}) is outside buildings`);
  }
});

test('the collision plan uses eleven static bodies with at most twenty boxes per compound', () => {
  const city = generateCity();
  const { ground, chunks, borders } = cityCollisionLayout(city);
  assert.equal(chunks.length + 2, 11);
  assert.equal(borders.length, 4);
  assert.equal(chunks.flatMap(chunk => chunk.surfaces).length, city.blocks.length);
  assert.ok(chunks.every(chunk => chunk.surfaces.length + chunk.buildings.length <= 20));
  assert.equal(chunks.reduce((count, chunk) => count + chunk.surfaces.length + chunk.buildings.length, 5), 184);
  assert.ok(ground.size[0] > city.cityEdge * 2 && ground.size[2] > city.cityEdge * 2);
  for (const { position: [x, y, z] } of city.spawns.sidewalks) {
    const boxes = chunks.flatMap(chunk => chunk.buildings);
    assert.equal(y, city.grid.curb);
    assert.ok(!boxes.some(({ center, size }) => Math.abs(x - center[0]) < size[0] / 2 && Math.abs(z - center[2]) < size[2] / 2));
  }
});

test('all four tiers are selectable and draw distance grows with quality', () => {
  assert.equal(qualityLevel(), qualityLevel('medium'));
  assert.equal(qualityLevel('unknown'), qualityLevel('medium'));
  for (const [level, name] of QUALITY_NAMES.entries()) {
    assert.equal(qualityLevel(name.toLowerCase()), level);
    if (level) assert.ok(QUALITY[name].distance > QUALITY[QUALITY_NAMES[level - 1]].distance);
  }
});
