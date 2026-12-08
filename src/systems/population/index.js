import { SIMULATION_TIERS } from '../scheduler/index.js';

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const cornerKey = (id, x, z) => `${id}:${x}:${z}`;

// R7-2: a lane graph from the lane-network kit carries its own walker graph (`laneGraph.walk`): sidewalk centre lines at the
// offset of each street class's cross-section, corner paths, crossings at junctions and mid-block crossings on long blocks.
// The legacy grid has no such graph and keeps the (roadWidth + sidewalk) / 2 corner offset.
function createWalkGraph(walk, curb, paths) {
  const nodes = new Map(), edges = [];
  for (const { id, x, z } of walk.nodes) nodes.set(id, { id, x, y: curb, z, links: [] });
  for (const e of walk.edges) {
    const a = nodes.get(e.a), b = nodes.get(e.b);
    if (a.links.some(link => link.to === b)) continue;
    const length = distance(a, b);
    if (!length) continue;
    const crossing = e.kind === 'crossing' ? e.id : null;
    const width = (crossing ? 2.4 : e.width ?? 2) / 2 - 0.3;
    const forward = { id: [a.id, b.id].sort().join('/'), from: a, to: b, length, crossing, width };
    a.links.push(forward);
    b.links.push({ ...forward, from: b, to: a });
    edges.push(forward);
  }
  void paths;
  const walks = edges.filter(edge => !edge.crossing);
  return { nodes, edges, walks, nearest: createNearest(walks, curb) };
}

function createNearest(walks, curb) {
  return point => {
    let best;
    for (const edge of walks) {
      const { from, to, length } = edge;
      const t = Math.max(0, Math.min(1, ((point.x - from.x) * (to.x - from.x) + (point.z - from.z) * (to.z - from.z)) / length ** 2));
      const position = { x: from.x + (to.x - from.x) * t, y: curb, z: from.z + (to.z - from.z) * t };
      const gap = distance(point, position);
      if (!best || gap < best.gap) best = { edge, position, gap };
    }
    return best;
  };
}

export function createSidewalkGraph(laneGraph, { roadWidth, sidewalk, curb = 0 } = {}, paths = []) {
  if (laneGraph.walk) return createWalkGraph(laneGraph.walk, curb, paths);
  const offset = (roadWidth + sidewalk) / 2;
  const intersections = new Map(laneGraph.intersections.map(item => [item.id, item]));
  const laneNodes = new Map(laneGraph.nodes.map(item => [item.id, item]));
  const nodes = new Map(), edges = [];
  function connect(a, b, crossing = null) {
    if (a.links.some(link => link.to === b)) return;
    const length = distance(a, b);
    const id = [a.id, b.id].sort().join('/');
    const width = (crossing ? 2.4 : sidewalk) / 2 - 0.3;
    const forward = { id, from: a, to: b, length, crossing, width };
    const reverse = { id, from: b, to: a, length, crossing, width };
    a.links.push(forward);
    b.links.push(reverse);
    edges.push(forward);
  }
  for (const { id, x, z } of intersections.values()) {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const key = cornerKey(id, sx, sz);
      nodes.set(key, { id: key, x: x + sx * offset, y: curb, z: z + sz * offset, links: [] });
    }
  }
  for (const lane of laneGraph.edges) {
    if (lane.kind !== 'lane' || lane.walkable === false) continue;
    const { intersection: from } = laneNodes.get(lane.from);
    const { intersection: to } = laneNodes.get(lane.to);
    const [dx, dz] = lane.direction;
    for (const side of [-1, 1]) {
      const a = nodes.get(cornerKey(from, dx || side, dz || side));
      const b = nodes.get(cornerKey(to, -dx || side, -dz || side));
      connect(a, b);
    }
    const a = nodes.get(cornerKey(from, dx || -1, dz || -1));
    const b = nodes.get(cornerKey(from, dx || 1, dz || 1));
    connect(a, b, from);
  }
  const streetCorners = [...nodes.values()].filter(node => node.links.length);
  for (const [i, path] of paths.entries()) {
    const route = path.map(([x, z], j) => {
      const id = `path:${i}:${j}`;
      const node = { id, x, z, y: curb, links: [] };
      nodes.set(id, node);
      return node;
    });
    for (let j = 1; j < route.length; j++) connect(route[j - 1], route[j]);
    for (const end of [route[0], route.at(-1)]) {
      const corner = streetCorners.reduce((best, node) => distance(end, node) < distance(end, best) ? node : best);
      connect(end, corner);
    }
  }
  const walks = edges.filter(edge => !edge.crossing);
  return {
    nodes, edges, walks,
    nearest(point) {
      let best;
      for (const edge of walks) {
        const { from, to, length } = edge;
        const t = Math.max(0, Math.min(1, ((point.x - from.x) * (to.x - from.x) + (point.z - from.z) * (to.z - from.z)) / length ** 2));
        const position = { x: from.x + (to.x - from.x) * t, y: curb, z: from.z + (to.z - from.z) * t };
        const gap = distance(point, position);
        if (!best || gap < best.gap) best = { edge, position, gap };
      }
      return best;
    },
  };
}

export function canSpawnPerson({ distance, visible, gap, inner, outer }) {
  return distance >= inner && distance <= outer && !visible && gap >= 2.4;
}

export function selectPersonSpawn(walks, actors, observer, { inner, outer, preferred, visible, eligible, random }) {
  const occupied = new Map();
  for (const actor of actors) {
    const edge = actor.edge;
    if (edge && distance(actor.agent.position, observer) <= outer) {
      occupied.set(edge.id, (occupied.get(edge.id) ?? 0) + 1);
    }
  }
  let best, bestScore = Infinity;
  for (const edge of walks) {
    const { from, to, length } = edge;
    if (Math.abs(from.x - observer.x) > outer + length || Math.abs(from.z - observer.z) > outer + length) continue;
    const steps = Math.ceil(length / 4);
    const variation = random();
    for (let i = 0; i < steps; i++) {
      const t = (i + 0.2 + variation * 0.6) / steps;
      const position = { x: from.x + (to.x - from.x) * t, y: from.y, z: from.z + (to.z - from.z) * t };
      const range = distance(position, observer);
      const score = (occupied.get(edge.id) ?? 0) * outer + Math.abs(range - preferred) + variation;
      if (score >= bestScore || !canSpawnPerson({ distance: range, inner, outer, visible: false, gap: Infinity }) ||
          eligible?.(position) === false) continue;
      const gap = Math.min(...actors.map(actor => distance(actor.agent.position, position)));
      if (!canSpawnPerson({ distance: range, inner, outer, visible: visible(position), gap })) continue;
      best = { position, edge };
      bestScore = score;
    }
  }
  return best;
}

export function itinerary(start, previous, random, { center, radius } = {}) {
  const queue = [{ corner: start, path: [] }];
  const visited = new Set([start]);
  // Avoid turning straight back unless this corner has no other exit.
  if (start.links.some(link => link.to !== previous)) visited.add(previous);
  for (const { corner, path } of queue) {
    if (path.length >= 4) continue;
    for (const link of corner.links) {
      if (visited.has(link.to)) continue;
      visited.add(link.to);
      queue.push({ corner: link.to, path: [...path, link] });
    }
  }
  const destinations = queue.filter(({ path }) => path.length >= 2);
  const nearby = center ? destinations.filter(({ path }) => path.every(link => distance(link.to, center) <= radius)) : [];
  const options = nearby.length ? nearby : destinations.length ? destinations : queue.slice(1);
  return options[Math.floor(random() * options.length)]?.path ?? [];
}

export function pinnedPerson(actor, now) {
  return actor.protected || actor.reactor || actor.crossing ||
    actor.reportUntil > now || actor.fleeUntil > now || actor.fightUntil > now;
}

export function recyclablePerson(actor, observer, far, now) {
  return !pinnedPerson(actor, now) &&
    (actor.expired || !actor.agent.dead && distance(actor.agent.position, observer) >= far + 0.75);
}

export function escapePath(start, danger, maxLinks = 4) {
  const queue = [{ corner: start, path: [], cost: 0 }];
  const visited = new Set([start]);
  let best = queue[0], score = distance(start, danger);
  for (let i = 0; i < queue.length; i++) {
    const { corner, path, cost } = queue[i];
    if (path.length >= maxLinks) continue;
    for (const link of corner.links) {
      if (link.crossing || visited.has(link.to)) continue;
      visited.add(link.to);
      const next = { corner: link.to, path: [...path, link], cost: cost + link.length };
      queue.push(next);
      const nextScore = distance(link.to, danger) - next.cost * 0.45;
      if (nextScore > score) { best = next; score = nextScore; }
    }
  }
  return best.path;
}

export function createPopulationSystem({ graph, scheduler, eligible, random = Math.random, emit = () => {} }) {
  const records = graph.walks.filter((_, i) => i % 3 === 0)
    .map(edge => ({ edge, offset: random() * edge.length, speed: 0.8 + random() * 0.6 }));
  let passed = 0, recycled = 0, statistical = records.length;
  const unregister = scheduler.register('population', {
    rate: context => context.active ? 2 : 0,
    update(dt, now, context) {
      const { actors, observer, config, visible, recycle } = context.population;
      statistical = 0;
      for (const record of records) {
        record.offset = (record.offset + record.speed * dt) % record.edge.length;
        const t = record.offset / record.edge.length;
        const { from, to } = record.edge;
        const point = { x: from.x + (to.x - from.x) * t, y: from.y, z: from.z + (to.z - from.z) * t };
        const range = distance(point, observer);
        if (range > config.far + 8) statistical++;
      }
      const live = actors.filter(actor => !actor.expired);
      if (live.filter(actor => distance(actor.agent.position, observer) < config.far).length >= config.people) return;
      const slot = (live.length >= config.people ? live : actors).find(actor =>
        recyclablePerson(actor, observer, config.far, now));
      if (!slot) return;
      const spawn = selectPersonSpawn(graph.walks, live, observer, {
        inner: Math.max(10, config.far * 0.45), outer: config.far - 1, preferred: config.far * 0.65, visible, eligible, random,
      });
      if (!spawn) return;
      const { position, edge } = spawn;
      recycle(slot, position, edge);
      recycled++;
      emit('population:spawned', { id: slot.id, position });
    },
  });

  return {
    graph,
    crossed() { passed++; },
    stats: () => ({ records: records.length, statistical, recycled, crossings: passed }),
    dispose: unregister,
  };
}

export default function populationExtension(options) {
  let system;
  return { id: 'population', quality: SIMULATION_TIERS,
    init(ctx) { system = createPopulationSystem({ ...options, emit: ctx.emit }); return system; },
    dispose() { system?.dispose(); } };
}
