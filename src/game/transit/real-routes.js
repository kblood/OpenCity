// R7-7a: T1 bus routes for the real-scale city, generated from its lane graph instead of read from a literal file. A line is a chain of
// the kerb-side lanes of one or more streets; stops are placed along that chain every ~345 m (the R7 target is 300 to 400 m), clear of
// the junction stand-offs, on the pavement beside the lane. The result is the same `gamesystems.transit.v1` data the legacy file holds,
// so roads.js resolves it on the traffic network unchanged. Pure and deterministic (graph in, same data out).
import { REAL_SCALE } from '../city/scale.js';

export const STOP_SPACING = 345;
export const STOP_MARGIN = 22; // from a lane end: the stop line, the crosswalk and the bus's own length

const round = value => Math.round(value * 100) / 100;

/** Offset from the street axis to the centre of the sidewalk strip on the positive side of the cross-section. */
export function sidewalkCentre(section) {
  const total = section.strips.reduce((sum, strip) => sum + strip.width, 0);
  let at = 0, best = 0;
  for (const strip of section.strips) {
    if (strip.kind === 'sidewalk') best = Math.max(best, at + strip.width / 2 - total / 2);
    at += strip.width;
  }
  return best;
}

/**
 * The sidewalk strip sidewalkCentre measures to (the outermost on the positive side): { pavement: its width, verge: the width of a
 * verge strip right inside it, toward the kerb, or 0 }.
 */
export function sidewalkStrips(section) {
  const total = section.strips.reduce((sum, strip) => sum + strip.width, 0);
  let at = 0, best = -Infinity, found = { pavement: 0, verge: 0 };
  section.strips.forEach((strip, i) => {
    const centre = at + strip.width / 2 - total / 2;
    if (strip.kind === 'sidewalk' && centre > best) {
      best = centre;
      found = { pavement: strip.width, verge: section.strips[i - 1]?.kind === 'verge' ? section.strips[i - 1].width : 0 };
    }
    at += strip.width;
  });
  return found;
}

/** The kerb-side lane of every link of a street in one direction, in travel order. */
function chainOf(graph, links, street, sign) {
  const linkOf = new Map(links.map(link => [link.id, link]));
  const lanes = graph.edges.filter(edge => edge.kind === 'lane' && edge.street === street && edge.laneIndex === edge.lanes - 1 && edge.sign === sign);
  const axis = lanes[0]?.axis;
  const key = point => axis === 'x' ? point.x : point.z;
  return lanes.map(edge => ({ edge, link: linkOf.get(edge.link) })).sort((a, b) => sign * (key(a.edge.path[0]) - key(b.edge.path[0])));
}

/** Where distance `d` along a lane edge's polyline is: { x, z, dir }. */
function pointOn(edge, d) {
  let left = d;
  for (let i = 1; i < edge.path.length; i++) {
    const a = edge.path[i - 1], b = edge.path[i], size = Math.hypot(b.x - a.x, b.z - a.z);
    if (left <= size || i === edge.path.length - 1) {
      const t = size ? Math.min(1, left / size) : 0;
      return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, dir: size ? [(b.x - a.x) / size, (b.z - a.z) / size] : edge.direction };
    }
    left -= size;
  }
  return { x: edge.path.at(-1).x, z: edge.path.at(-1).z, dir: edge.direction };
}

const edgeLength = edge => edge.path.reduce((sum, point, i) => i ? sum + Math.hypot(point.x - edge.path[i - 1].x, point.z - edge.path[i - 1].z) : 0, 0);

/**
 * Stops along a chain of lane edges. Targets are `spacing` apart along the whole chain; one that falls inside a lane end's margin (or on
 * a link too short to hold a stop) slides to the nearest legal point. Returns [{ edge, s, x, z, dir, along }] with `along` the chain distance.
 */
export function placeStops(chain, { spacing = STOP_SPACING, margin = STOP_MARGIN, first = spacing / 2, targets } = {}) {
  const spans = [];
  let at = 0, end = null;
  for (const { edge } of chain) {
    const size = edgeLength(edge), start = edge.path[0];
    // the junction between two lanes counts towards the distance, so `along` is distance on the ground
    if (end) at += Math.hypot(start.x - end.x, start.z - end.z);
    spans.push({ edge, from: at, size, lo: at + margin, hi: at + size - margin });
    at += size;
    end = edge.path.at(-1);
  }
  const legal = spans.filter(span => span.hi - span.lo >= 8);
  const make = (span, along) => ({ edge: span.edge, s: along - span.from, along, ...pointOn(span.edge, along - span.from) });
  // the legal point nearest `want`, inside [min, max] when that interval holds one
  const nearest = (want, min = -Infinity, max = Infinity) => {
    let best = null;
    for (const span of legal) {
      const lo = Math.max(span.lo, min), hi = Math.min(span.hi, max);
      if (hi < lo) continue;
      const along = Math.min(hi, Math.max(lo, want));
      if (!best || Math.abs(along - want) < best.miss) best = { span, along, miss: Math.abs(along - want) };
    }
    return best;
  };
  if (targets) return targets.map(want => nearest(want)).filter(Boolean).map(({ span, along }) => make(span, along));
  const stops = [];
  let want = first;
  while (want < at - margin) {
    const previous = stops.at(-1);
    // never closer than 305 m to the stop before, never farther than 395 m
    const pick = (previous && nearest(want, previous.along + 305, previous.along + 395)) || nearest(want);
    if (!pick) break;
    stops.push(make(pick.span, pick.along));
    want = pick.along + spacing;
  }
  return stops;
}

/**
 * The bus data for a real lane graph.
 * @param {{ edges: object[] }} graph  the lane graph (laneGraph of createRealLaneGraph)
 * @param {object[]} links             network.links: { id, street, class, line }
 * @param {object} [profiles]          cross-sections (REAL_SCALE.streets)
 */
export function realTransitData(graph, links, profiles = REAL_SCALE.streets) {
  const stops = [], lines = [];
  const stopAt = (id, name, stop, edge) => {
    const section = profiles[edge.class], link = links.find(item => item.id === edge.link);
    // from the lane centre out to the pavement, along the side the lane is on
    const [a] = link.line;
    const lateral = edge.axis === 'x' ? stop.z - a[1] : stop.x - a[0];
    const out = Math.sign(lateral) * Math.max(0, sidewalkCentre(section) - Math.abs(lateral));
    const at = edge.axis === 'x' ? [stop.x, stop.z + out] : [stop.x + out, stop.z];
    // `pavement` and `verge`: the sidewalk's width and the verge's inside it, where the shelter may stand (transit/structures.js stopLayout)
    stops.push({ id, name, at: [round(at[0]), round(at[1])], dir: stop.dir.map(round), kind: 'bus', rate: 1.6, lane: edge.id, s: round(stop.s),
      ...sidewalkStrips(section) });
    return id;
  };
  const SERVICE = { day: 90, peak: 60, night: 180 };

  // Two-way lines on the arterials: the same stop positions along the street in both directions.
  const streets = [['arterial.ew', 'R1', 'East-West Arterial', '#e8a21b', ['Westgate', 'Fair Oaks', 'Central', 'Eastgate', 'Harbour Point']],
    ['arterial.ns', 'R2', 'North-South Arterial', '#2f8fe0', ['Southfield', 'Pinecrest', 'Central', 'Northgate', 'Lakeview']]];
  for (const [street, id, name, color, names] of streets) {
    const forward = chainOf(graph, links, street, 1), backward = chainOf(graph, links, street, -1);
    if (!forward.length || !backward.length) continue;
    const there = placeStops(forward);
    const out = there.map((stop, i) => stopAt(`${id.toLowerCase()}-f${i}`, names[i % names.length], stop, stop.edge));
    // the way back stops at the same places along the street, on the opposite carriageway
    const total = Math.abs(forward.at(-1).edge.path.at(-1)[forward[0].edge.axis] - forward[0].edge.path[0][forward[0].edge.axis]);
    const back = placeStops(backward, { targets: there.map(stop => total - stop.along).reverse() });
    const returning = back.map((stop, i) => stopAt(`${id.toLowerCase()}-b${i}`, names[(there.length - 1 - i) % names.length], stop, stop.edge));
    lines.push({ id, name, mode: 'bus', color, service: SERVICE, stops: out, return: returning, vehicle: { capacity: 36, length: 12 } });
  }

  // Downtown circuit: a clockwise loop of the downtown rectangle (arterial south side, east, north and west streets).
  const loop = [['arterial.ew', 1, 43, 357], ['downtown.v2.0', 1], ['downtown.u3.0', -1], ['downtown.v0.0', -1]];
  const chain = [];
  for (const [street, sign, from, to] of loop) {
    let part = chainOf(graph, links, street, sign);
    if (from !== undefined) part = part.filter(({ edge }) => Math.min(edge.path[0].x, edge.path.at(-1).x) >= from - 1 && Math.max(edge.path[0].x, edge.path.at(-1).x) <= to + 1);
    chain.push(...part);
  }
  if (chain.length >= 4) {
    const ring = placeStops(chain, { spacing: STOP_SPACING, first: STOP_SPACING / 3 });
    const ids = ring.map((stop, i) => stopAt(`d1-${i}`, ['Ledger Plaza', 'Market Square', 'Key Lime Row', 'Old Quarter', 'Dockside', 'South Cross'][i % 6], stop, stop.edge));
    if (ids.length >= 3) lines.push({ id: 'D1', name: 'Downtown Circuit', mode: 'bus', color: '#8a5fd0', loop: true, service: { day: 100, peak: 70, night: 200 }, stops: ids, dwell: {} });
  }
  return { schema: 'gamesystems.transit.v1', id: 'opencity-real', note: 'Generated from the real lane graph (R7-7a).', stops, lines };
}
