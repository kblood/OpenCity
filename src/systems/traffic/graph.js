const length = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const point = (x, z) => ({ x, z });
function lerp(a, b, t) {
  const at = point(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
  if (a.y !== undefined || b.y !== undefined) at.y = (a.y ?? 0) + ((b.y ?? 0) - (a.y ?? 0)) * t;
  return at;
}

function arc(points) {
  const segments = [];
  let distance = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const size = length(a, b);
    if (!size) continue;
    segments.push({ a, b, start: distance, size, yaw: Math.atan2(b.x - a.x, b.z - a.z) });
    distance += size;
  }
  return { segments, length: distance };
}

export function sampleArc(edge, distance) {
  const at = Math.min(edge.length, Math.max(0, distance));
  const segment = edge.segments.find(item => at < item.start + item.size) ?? edge.segments.at(-1);
  const sample = { ...lerp(segment.a, segment.b, (at - segment.start) / segment.size), yaw: segment.yaw };
  if (sample.y !== undefined) sample.pitch = -Math.atan2((segment.b.y ?? 0) - (segment.a.y ?? 0), segment.size);
  return sample;
}

export function projectArc(edge, at) {
  let best = { s: 0, distance: Infinity, yaw: 0 };
  for (const { a, b, start, size, yaw } of edge.segments) {
    const t = Math.min(1, Math.max(0, ((at.x - a.x) * (b.x - a.x) + (at.z - a.z) * (b.z - a.z)) / size ** 2));
    const sample = lerp(a, b, t);
    const distance = Math.hypot(length(at, sample), at.y === undefined ? 0 : (at.y - (sample.y ?? 0)) * 1.8);
    if (distance < best.distance) best = { s: start + size * t, distance, yaw };
  }
  return best;
}

class RouteFrontier {
  entries = [];

  push(entry) {
    const entries = this.entries;
    let i = entries.length;
    entries.push(entry);
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2);
      if (entries[parent].priority <= entry.priority) break;
      entries[i] = entries[parent];
      i = parent;
    }
    entries[i] = entry;
  }

  pop() {
    const entries = this.entries;
    const first = entries[0];
    const last = entries.pop();
    if (!entries.length) return first;
    let i = 0;
    while (i * 2 + 1 < entries.length) {
      let child = i * 2 + 1;
      if (entries[child + 1]?.priority < entries[child].priority) child++;
      if (entries[child].priority >= last.priority) break;
      entries[i] = entries[child];
      i = child;
    }
    entries[i] = last;
    return first;
  }
}

export function createTrafficGraph(graph, { parallelSpacing = 0, arterialSpeed = 13, cacheSize = 192, laneOffsets } = {}) {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const intersections = new Map(graph.intersections.map(item => [item.id, {
    ...item, mode: item.mode ?? (item.incoming.length === 4 ? 'signal' : item.incoming.length === 3 ? 'stop' : 'yield'),
  }]));
  const byId = new Map(), approach = new Map(), departure = new Map(), lanes = [];
  const closed = new Set(), cache = new Map();
  let hits = 0, searches = 0, version = 0, maxSpeed = 1;

  function add(edge) {
    byId.set(edge.id, edge);
    maxSpeed = Math.max(maxSpeed, edge.speedLimit);
    return edge;
  }

  for (const raw of graph.edges) {
    if (raw.kind !== 'lane') continue;
    const from = nodes.get(raw.from), to = nodes.get(raw.to);
    const [dx, dz] = raw.direction;
    const offsets = raw.path ? [0] : laneOffsets?.(raw) ?? (parallelSpacing && raw.speedLimit >= arterialSpeed ?
      [-parallelSpacing / 2, parallelSpacing / 2] : [0]);
    const variants = offsets.map((offset, index) => {
      const points = raw.path ?? [point(from.x - dz * offset, from.z + dx * offset), point(to.x - dz * offset, to.z + dx * offset)];
      const a = points[0], b = points.at(-1);
      return add({ ...raw, id: index === 0 ? raw.id : `${raw.id}:outer`, base: raw.id, index: raw.laneIndex ?? index,
        a, b, next: raw.next?.slice() ?? [], neighbors: [], ...arc(points) });
    });
    for (const lane of variants) lane.neighbors = raw.neighbor ? [raw.neighbor] : variants.filter(other => other !== lane).map(other => other.id);
    if (raw.type !== 'weave') lanes.push(...variants);
    approach.set(raw.to, variants);
    departure.set(raw.from, variants);
  }

  for (const raw of graph.edges) {
    if (raw.kind !== 'connector') continue;
    const incoming = approach.get(raw.from), outgoing = departure.get(raw.to);
    for (const entry of incoming) {
      if (incoming.length > 1 && (raw.turn === 'left' && entry.index !== 0 ||
          raw.turn === 'right' && entry.index !== incoming.length - 1 ||
          raw.turn === 'straight' && outgoing.length === 1 && entry.index !== 0 &&
          incoming[0].next.some(id => byId.get(id).turn === 'straight'))) continue;
      let targets = outgoing;
      if (outgoing.length > 1) {
        const preferred = raw.turn === 'left' ? 0 : raw.turn === 'right' ? outgoing.length - 1 : entry.index;
        targets = [outgoing[preferred]];
      }
      for (const exit of targets) {
        const a = entry.b, b = exit.a;
        // R7-2: a connector from the lane-network kit names its own control point (any angle); the legacy grid derives it.
        const control = raw.control ? point(...raw.control) : raw.uTurn ? point(...raw.path[1])
          : entry.direction[0] === 0 ? point(a.x, b.z) : point(b.x, a.z);
        const points = raw.turn === 'straight' ? [a, b] :
          Array.from({ length: 13 }, (_, i) => {
            const t = i / 12;
            return lerp(lerp(a, control, t), lerp(control, b, t), t);
          });
        const [dx, dz] = entry.direction;
        const axis = entry.axis ?? (dx ? 'x' : 'z');
        const group = raw.turn === 'left' ? `${axis}:${entry.sign ?? dx + dz}` : axis;
        const connector = add({ ...raw, id: entry.index || exit.index ? `${raw.id}@${entry.index}:${exit.index}` : raw.id,
          a, b, incoming: entry.id, outgoing: exit.id, group, next: [exit.id], ...arc(points) });
        entry.next.push(connector.id);
      }
    }
  }

  function cacheRoute(key, route) {
    if (cacheSize > 0) {
      cache.set(key, route);
      if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
    }
    return route?.slice() ?? null;
  }

  function route(from, to) {
    if (!byId.has(from) || !byId.has(to) || (closed.has(to) && from !== to)) return null;
    const key = `${from}>${to}`;
    if (cache.has(key)) {
      hits++;
      const cached = cache.get(key);
      cache.delete(key);
      return cacheRoute(key, cached);
    }
    searches++;
    const goal = byId.get(to).b;
    const open = new RouteFrontier(), parents = new Map(), costs = new Map([[from, 0]]);
    open.push({ id: from, cost: 0, priority: 0 });
    while (open.entries.length) {
      const current = open.pop();
      if (costs.get(current.id) !== current.cost) continue;
      if (current.id === to) {
        const path = [to];
        for (let id = to; parents.has(id);) { id = parents.get(id); path.push(id); }
        return cacheRoute(key, path.reverse());
      }
      for (const id of byId.get(current.id).next) {
        if (closed.has(id)) continue;
        const edge = byId.get(id);
        // A lane change inside a junction (laneShift, R7-2) costs a little, so equal routes keep their lane.
        const cost = current.cost + edge.length / edge.speedLimit + (edge.laneShift ?? 0) * 1.5;
        if (cost >= (costs.get(id) ?? Infinity)) continue;
        costs.set(id, cost);
        parents.set(id, current.id);
        open.push({ id, cost, priority: cost + length(edge.b, goal) / maxSpeed });
      }
    }
    return cacheRoute(key, null);
  }

  return {
    byId, lanes, intersections, route,
    setClosed(id, value = true) {
      if (!byId.has(id) || closed.has(id) === value) return false;
      if (value) closed.add(id); else closed.delete(id);
      version++;
      cache.clear();
      return true;
    },
    isClosed: id => closed.has(id),
    get version() { return version; },
    stats: () => ({ searches, hits, cached: cache.size, closures: closed.size }),
  };
}
