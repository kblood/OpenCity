// Bus routes on the city's lane graph: a stop becomes (lane, s), a line becomes a polyline of lanes and connectors with a map
// from path distance back to (lane, s). The core (extensions/transit) only ever sees the polyline, so a different road
// network (W0's) needs a different resolver and nothing else.
import { compile } from '../../vendor/extensions/transit/index.js';
import { projectArc, sampleArc } from '../../systems/traffic/graph.js';

const STEP = 6;

export function createRoadResolver(network) {
  const lanes = network.lanes.filter(lane => lane.kind === 'lane');

  /** The lane a stop at `stop.at` (on the pavement) belongs to: the nearest lane running the way the bus does. */
  function laneFor(stop) {
    const point = { x: stop.at[0], z: stop.at[1] };
    // R7-7a: generated stops name their lane (a real arterial's pavement lies within a few metres of the next street's lanes)
    const named = stop.lane && network.byId.get(stop.lane);
    if (named) {
      const hit = projectArc(named, stop.s === undefined ? point : sampleArc(named, stop.s));
      return { lane: named, s: Math.min(named.length - 3, Math.max(3, stop.s ?? hit.s)), distance: hit.distance };
    }
    let best = null;
    for (const lane of lanes) {
      if (stop.dir && lane.direction && lane.direction[0] * stop.dir[0] + lane.direction[1] * stop.dir[1] < 0.9) continue;
      const hit = projectArc(lane, point);
      if (hit.distance < (best?.distance ?? 14)) best = { lane, s: hit.s, distance: hit.distance };
    }
    if (!best) throw new Error(`transit: no lane near stop ${stop.id} at ${stop.at}`);
    // keep the bus clear of the intersection ends it has to brake for
    best.s = Math.min(best.lane.length - 3, Math.max(3, best.s));
    return best;
  }

  /** Points along one edge between two distances, appended to `out`; records the edge map entry. */
  function walk(edge, from, to, out, map) {
    const length = Math.max(0, to - from);
    const count = Math.max(1, Math.ceil(length / STEP));
    const start = out.length ? out.at(-1).s : 0;
    for (let i = 0; i <= count; i++) {
      const at = sampleArc(edge, from + length * i / count);
      const prev = out.at(-1);
      if (prev && Math.hypot(prev.x - at.x, prev.z - at.z) < 0.05) continue;
      out.push({ x: at.x, y: at.y ?? 0, z: at.z, s: prev ? prev.s + Math.hypot(prev.x - at.x, prev.z - at.z) : 0 });
    }
    map.push({ edge: edge.id, kind: edge.kind, s0: start, s1: out.at(-1).s, e0: from, e1: to, length: edge.length });
  }

  /** Resolve one leg: an ordered list of stops (a loop closes on its first) into a polyline and an edge map. */
  function leg(stops, { closed = false } = {}) {
    const placed = stops.map(laneFor);
    if (closed) placed.push(placed[0]);
    const points = [], map = [];
    for (let i = 0; i < placed.length - 1; i++) {
      const a = placed[i], b = placed[i + 1];
      if (a.lane.id === b.lane.id && b.s > a.s) { walk(a.lane, a.s, b.s, points, map); continue; }
      const route = network.route(a.lane.id, b.lane.id);
      if (!route) throw new Error(`transit: no route from ${stops[i].id} to ${stops[(i + 1) % stops.length].id}`);
      route.forEach((id, k) => walk(network.byId.get(id), k === 0 ? a.s : 0, k === route.length - 1 ? b.s : network.byId.get(id).length, points, map));
    }
    // R7-7a-2: the lane and distance each stop was placed at, kept with the edge map so a bus halts at the stop itself and not at the
    // point a path distance maps to (the compiled path is resampled, so a long line drifts by tens of metres towards its end).
    map.places = new Map(stops.map((stop, i) => [stop.id, { edge: placed[i].lane.id, s: placed[i].s }]));
    return { points, map, placed };
  }

  return { laneFor, leg, lanes };
}

/** Where on the network a run's path distance s is: { edge, s, kind } with connectors resolved to the lane before them. */
export function locate(map, s, loopLength = 0) {
  if (!map.length) return null;
  const length = map.at(-1).s1;
  const at = loopLength ? ((s % length) + length) % length : Math.min(length, Math.max(0, s));
  let index = map.findIndex(entry => at <= entry.s1);
  if (index < 0) index = map.length - 1;
  let entry = map[index];
  while (entry.kind !== 'lane' && index > 0) entry = map[--index];
  if (entry.kind !== 'lane') entry = map.find(item => item.kind === 'lane') ?? entry;
  const along = Math.min(1, Math.max(0, (at - entry.s0) / Math.max(1e-6, entry.s1 - entry.s0)));
  return { edge: entry.edge, s: entry.e0 + (entry.e1 - entry.e0) * along, entry };
}

/** Compile transit data whose road lines run on `network`. Returns { net, maps }: maps[`${line}:${leg}`] is the edge map of a road leg. */
export function compileOnRoads(network, def) {
  const resolver = createRoadResolver(network);
  const maps = new Map();
  const byId = new Map(def.stops.map(stop => [stop.id, stop]));
  const net = compile(def, {
    resolve(line) {
      const stops = ids => ids.map(id => byId.get(id));
      const legs = line.loop ? [resolver.leg(stops(line.stops), { closed: true })]
        : [resolver.leg(stops(line.stops)), resolver.leg(stops(line.return ?? [...line.stops].reverse()))];
      legs.forEach((leg, i) => maps.set(`${line.id}:${i}`, leg.map));
      return legs.map(leg => leg.points);
    },
  });
  return { net, maps };
}
