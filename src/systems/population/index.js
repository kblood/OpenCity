import { SIMULATION_TIERS } from '../scheduler/index.js';

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const cornerKey = (id, x, z) => `${id}:${x}:${z}`;

export function createSidewalkGraph(laneGraph, { roadWidth, sidewalk, curb = 0 }) {
  const offset = (roadWidth + sidewalk) / 2;
  const intersections = new Map(laneGraph.intersections.map(item => [item.id, item]));
  const laneNodes = new Map(laneGraph.nodes.map(item => [item.id, item]));
  const nodes = new Map(), edges = [];
  function connect(a, b, crossing = null) {
    if (a.links.some(link => link.to === b)) return;
    const length = distance(a, b);
    const forward = { from: a, to: b, length, crossing };
    const reverse = { from: b, to: a, length, crossing };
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
    if (lane.kind !== 'lane') continue;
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

export function createPopulationSystem({ graph, scheduler, random = Math.random, emit = () => {} }) {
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
      const live = actors.filter(actor => !actor.expired && distance(actor.agent.position, observer) < config.far).length;
      if (live >= config.people) return;
      const slot = actors.find(actor => (actor.expired || !actor.reactor &&
        distance(actor.agent.position, observer) > config.far + 9) && !actor.protected);
      if (!slot) return;
      const inner = Math.min(config.far - 6, Math.max(13, config.far * 0.62));
      const start = Math.floor(random() * records.length);
      for (let i = 0; i < records.length; i++) {
        const { edge, offset } = records[(start + i) % records.length];
        const t = offset / edge.length;
        const { from, to } = edge;
        const position = { x: from.x + (to.x - from.x) * t, y: from.y, z: from.z + (to.z - from.z) * t };
        const gap = scheduler.spatial.query(position.x, position.z, 2.4, value => value.kind === 'pedestrian').length ? 0 : Infinity;
        if (!canSpawnPerson({ distance: distance(position, observer), visible: visible(position), gap, inner, outer: config.far })) continue;
        recycle(slot, position, edge, now);
        recycled++;
        emit('population:spawned', { id: slot.id, position });
        break;
      }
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
