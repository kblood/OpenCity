const HEIGHT = 5.4;
const WIDTH = 17.8;
const SPEED = 28;
const RAMP_SPEED = 15.3;
const ACCESS_X = 96;
const point = (x, y, z) => ({ x, y, z });
const mid = (a, b) => point((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);

function right(a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const length = Math.hypot(dx, dz);
  return [-dz / length, dx / length];
}

function offset(path, distance, closed = false) {
  return path.map((p, i) => {
    const previous = path[i - 1] ?? (closed ? path.at(-1) : p);
    const next = path[i + 1] ?? (closed ? path[0] : p);
    const a = previous !== p ? right(previous, p) : right(p, next);
    const b = next !== p ? right(p, next) : a;
    const scale = distance / (1 + a[0] * b[0] + a[1] * b[1]);
    return point(p.x + (a[0] + b[0]) * scale, p.y, p.z + (a[1] + b[1]) * scale);
  });
}

export function highwayPlan(streetEdge, accessX) {
  const edge = streetEdge + 48.5;
  const inside = edge - 38, outside = edge + 39;
  const radius = 48;
  const tangent = edge - radius;
  const stations = [];
  function straight(a, b, hubs = []) {
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const split = [0, ...hubs.map(hub => Math.abs(hub - a.x) / length).sort((l, r) => l - r), 1];
    for (let i = 1; i < split.length; i++) {
      const start = split[i - 1], end = split[i];
      const n = Math.ceil((end - start) * length / 55);
      for (let j = 0; j < n; j++) {
        const t = start + (end - start) * j / n;
        stations.push(point(a.x + (b.x - a.x) * t, HEIGHT, a.z + (b.z - a.z) * t));
      }
    }
  }
  function corner(x, z, from) {
    for (let i = 0; i < 10; i++) {
      const a = from + Math.PI * i / 20;
      stations.push(point(x + Math.cos(a) * radius, HEIGHT, z + Math.sin(a) * radius));
    }
  }
  const hubs = [accessX - ACCESS_X, accessX - 56, accessX, accessX + 56, accessX + ACCESS_X];
  straight(point(-tangent, HEIGHT, -edge), point(tangent, HEIGHT, -edge), hubs);
  corner(tangent, -tangent, -Math.PI / 2);
  straight(point(edge, HEIGHT, -tangent), point(edge, HEIGHT, tangent));
  corner(tangent, tangent, 0);
  straight(point(tangent, HEIGHT, edge), point(-tangent, HEIGHT, edge), hubs);
  corner(-tangent, tangent, Math.PI / 2);
  straight(point(-edge, HEIGHT, tangent), point(-edge, HEIGHT, -tangent));
  corner(-tangent, -tangent, Math.PI);
  return { edge, inside, outside, accessX, stations,
    spurs: [-1, 1].map(side => ({ columnX: accessX, end: side, z: [side * inside, side * outside] })) };
}

// Draw and collision use the same oriented boxes. The supplied path is the
// top of the road, so a kerb, ramp and lane pose agree at both ends.
function slab(add, a, b, width, thickness, color, extra = {}) {
  const center = mid(a, b);
  const flatLength = Math.hypot(b.x - a.x, b.z - a.z);
  const yaw = Math.atan2(b.x - a.x, b.z - a.z);
  const pitch = -Math.atan2(b.y - a.y, flatLength);
  const rise = Math.cos(pitch) * thickness / 2;
  const shift = Math.sin(pitch) * thickness / 2;
  add({ x: center.x - Math.sin(yaw) * shift, y: center.y - rise, z: center.z - Math.cos(yaw) * shift,
    width, height: thickness, depth: Math.hypot(flatLength, b.y - a.y) + (extra.overlap ?? 0.04),
    color, yaw, pitch, ...extra });
}

function raised(p, amount) {
  return point(p.x, p.y + amount, p.z);
}

function barrier(add, a, b) {
  slab(add, raised(a, 0.9), raised(b, 0.9), 0.47, 0.9, '#aba79c', { solid: true, overlap: 0.32 });
}

function length(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function paint(add, a, b, color, dashed = false) {
  const distance = length(a, b);
  const sample = t => raised(point(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t), 0.016);
  if (!dashed) {
    slab(add, sample(0), sample(1), 0.14, 0.01, color);
    return;
  }
  for (let d = 0.6; d < distance - 1; d += 9) {
    slab(add, sample(d / distance), sample(Math.min(1, (d + 3.8) / distance)), 0.15, 0.01, color);
  }
}

export function addHighway(city, plan, add) {
  const { stations, edge, inside, outside, accessX } = plan;
  city.cityEdge = outside + 9;
  const { laneGraph } = city;
  const lanes = new Map(laneGraph.edges.filter(e => e.kind === 'lane').map(e => [e.id, e]));
  const nodes = new Map(laneGraph.nodes.map(n => [n.id, n]));
  function node(id, pose, intersection) {
    const item = { id, ...pose, intersection };
    nodes.set(id, item);
    laneGraph.nodes.push(item);
    return item;
  }
  function lane(id, path, speedLimit, type, fromJunction, toJunction) {
    const from = node(`${id}:start`, path[0], fromJunction?.id);
    const to = node(`${id}:end`, path.at(-1), toJunction?.id);
    const [nx, nz] = right(path[0], path[1]);
    const road = { id, kind: 'lane', from: from.id, to: to.id, path, direction: [nz, -nx],
      speedLimit, walkable: false, district: 'highway', type, next: [] };
    laneGraph.edges.push(road);
    lanes.set(id, road);
    return road;
  }
  function turn(entry, exit, junction) {
    const a = nodes.get(entry.to), b = nodes.get(exit.from);
    const [dx, dz] = entry.direction, [ex, ez] = exit.direction;
    const cross = dx * ez - dz * ex;
    const kind = cross > 0 ? 'right' : 'left';
    const id = `turn:${entry.id}:${exit.id}`;
    laneGraph.edges.push({ id, from: a.id, to: b.id, kind: 'connector', intersection: junction.id, turn: kind,
      speedLimit: 5, path: [[a.x, a.z], [a.x + dx * 6, a.z + dz * 6], [b.x, b.z]] });
  }

  const lanesAt = [];
  for (const sign of [1, -1]) {
    const paths = [2.15, 6.45].map(d => offset(stations, sign * d, true));
    const rows = stations.map((_, i) => paths.map((path, j) => {
      const next = (i + 1) % path.length;
      const points = [path[i], path[next]];
      return lane(`reach:${sign}:${i}:${j}`, sign > 0 ? points : points.reverse(), SPEED, 'mainline');
    }));
    for (const [i, pair] of rows.entries()) {
      for (const [j, road] of pair.entries()) {
        road.next.push(rows[(i + sign + rows.length) % rows.length][j].id);
        road.neighbor = pair[1 - j].id;
        road.laneIndex = j;
      }
    }
    for (const [i, pair] of rows.entries()) {
      const previous = rows[(i - sign + rows.length) % rows.length];
      const next = rows[(i + sign + rows.length) % rows.length];
      for (const [j, road] of pair.entries()) {
        const start = nodes.get(road.from), end = nodes.get(pair[1 - j].to);
        if (length(start, end) < 30) continue;
        const [dx, dz] = road.direction;
        const roadLength = (end.x - start.x) * dx + (end.z - start.z) * dz;
        const cross = (end.x - start.x) * -dz + (end.z - start.z) * dx;
        const path = Array.from({ length: 9 }, (_, k) => {
          const t = k / 8;
          const lateral = t * t * (3 - 2 * t);
          return point(start.x + dx * roadLength * t - dz * cross * lateral, HEIGHT,
            start.z + dz * roadLength * t + dx * cross * lateral);
        });
        const transition = lane(`reach:weave:${sign}:${i}:${j}`, path, SPEED - 3, 'weave');
        previous[j].next.push(transition.id);
        transition.next.push(next[1 - j].id);
      }
    }
    lanesAt.push(rows);
  }

  for (const side of [-1, 1]) for (const outer of [false, true]) {
    const n = outer ? outside : inside;
    const z = side * n;
    const direction = side * (outer ? 1 : -1);
    const sign = outer ? -1 : 1;
    const network = lanesAt[outer ? 1 : 0];
    const junction = laneGraph.intersections.find(j => j.x === accessX && j.z === z);
    for (const on of [false, true]) {
      const hand = (on ? direction : -direction);
      const x = accessX + hand * ACCESS_X;
      const station = stations.findIndex(p => Math.abs(p.x - x) < 1e-5 && Math.abs(p.z - side * edge) < 1e-5);
      const nextIndex = station + (sign > 0 ? 0 : -1);
      const prevIndex = station + (sign > 0 ? -1 : 0);
      const outgoing = network[nextIndex][1];
      const incoming = network[prevIndex][1];
      const merge = nodes.get(outgoing.from);
      const ground = point(accessX + hand * 6, 0, z + direction * 3);
      const rampPath = Array.from({ length: 19 }, (_, i) => {
        const t = i / 18;
        const smooth = t * t * (3 - 2 * t);
        return point(ground.x + (merge.x - ground.x) * t, HEIGHT * smooth, ground.z + (merge.z - ground.z) * smooth);
      });
      const id = `reach:ramp:${side}:${outer ? 'outer' : 'inner'}:${on ? 'on' : 'off'}`;
      const road = lane(id, on ? rampPath : rampPath.slice().reverse(), RAMP_SPEED, 'ramp',
        on ? junction : undefined, on ? undefined : junction);
      if (on) {
        road.next.push(outgoing.id);
        for (const entry of junction.incoming) turn(lanes.get(entry), road, junction);
      } else {
        incoming.next.push(road.id);
        for (const exit of junction.outgoing) turn(road, lanes.get(exit), junction);
      }
      const rails = [-2.64, 2.64].map(d => offset(rampPath, d));
      for (let i = 1; i < rampPath.length; i++) {
        const a = rampPath[i - 1], b = rampPath[i];
        slab(add, raised(a, -0.024), raised(b, -0.024), 5.55, 0.55, '#40484e', { solid: true, surface: true, overlap: 0.25 });
        for (const rail of rails) {
          paint(add, rail[i - 1], rail[i], '#e4dac1');
          if (i > 3 && i < rampPath.length - 4) barrier(add, rail[i - 1], rail[i]);
        }
      }
      city.rampEnds.push({ id, x: ground.x, z: ground.z, on, direction, side, outer });
    }
  }

  for (const side of [-1, 1]) {
    const from = point(accessX, 0.004, side * (city.streetEdge - 1.5));
    const to = point(accessX, 0.004, side * (outside + 6));
    slab(add, from, to, city.grid.roadWidth, 0.03, '#383f47');
    paint(add, from, to, '#d7b064', true);
    for (const sign of [-1, 1]) {
      const shoulder = accessX + sign * 5.8;
      paint(add, point(shoulder, from.y, from.z), point(shoulder, to.y, to.z), '#e3daca');
    }
  }

  const rails = [-8.7, 0, 8.7].map(d => offset(stations, d, true));
  const dashes = [-4.3, 4.3].map(d => offset(stations, d, true));
  for (const [i, a] of stations.entries()) {
    const j = (i + 1) % stations.length;
    const b = stations[j], p = mid(a, b);
    const open = Math.abs(Math.abs(p.z) - edge) < 0.01 && Math.abs(Math.abs(p.x - accessX) - 74) < 26;
    slab(add, a, b, WIDTH, 0.72, '#343d45', { solid: true, surface: true, overlap: 1.65 });
    const support = i % 2 === 0 && Math.abs(p.x - accessX) > 10;
    if (support) add({ x: p.x, y: 2.36, z: p.z, width: 2.65, height: 4.72, depth: 2.65,
      color: '#a39f94', solid: true, support: true });
    for (const [k, rail] of rails.entries()) {
      if (!open || k === 1) barrier(add, rail[i], rail[j]);
      if (k !== 1) paint(add, rail[i], rail[j], '#e8d8ae');
    }
    for (const dash of dashes) paint(add, dash[i], dash[j], '#e7e5d7', true);
  }
  city.highway = { stations, edge, height: HEIGHT, speedLimit: SPEED };
}
