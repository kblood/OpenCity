// Lane network: streets (a class and a polyline each) become a multi-lane driving graph. Pure and engine-free.
//
// `buildLaneNetwork({ streets })` takes the `streets` of `layoutDistrict` (or any `{ id, class, line }` list), finds where
// they cross, meet or end, cuts them into links, and lays one lane edge per lane of each link's cross-section and
// direction (`analyseSection`: lanes are numbered from the axis outwards, 0 nearest the median). Each junction gets
//
// - a control kind chosen by the classes that meet there (`junctionControl`): `signal`, all-way `stop` or `yield`;
// - connectors from lane to lane with turn-lane connectivity: left turns leave the innermost lane for the innermost exit
//   lane, right turns the outermost for the outermost, and through traffic may change by one lane inside the junction
//   (lane choice happens at junctions only: there are no mid-block lane changes);
// - a stand-off from the junction centre to the lane ends, from the crossing streets' kerb widths.
//
// Besides the lane graph it returns the kerb parking runs (from each cross-section's parking strips, nothing assumed),
// the sidewalk centre lines and the crossings for a walker graph (at junctions and, on long links, mid-block), and
// per-class speeds. The graph uses OpenCity's lane-graph schema: `{ nodes, edges, intersections }` where a lane edge is
// `{ kind: 'lane', from, to, path: [{ x, z }], direction, speedLimit, ... }` and a connector is
// `{ kind: 'connector', from, to, path, control, turn, ... }`.
//
// Conventions as streets.js: x east, z south, traffic keeps right (unless `driveOn: 'left'`), a turn is `right` when
// `dx * ez - dz * ex > 0`.
import { STREET_PROFILES } from './profiles.js';
import { analyseSection, offsetPolyline, resolveSection } from './streets.js';

const r2 = v => Math.round(v * 100) / 100;
const r3 = v => Math.round(v * 1000) / 1000;
const EPS = 1e-9;

/** How much a class matters at a junction. Alleys do not count against the street they meet. */
export const CLASS_RANK = Object.freeze({ arterial: 4, downtown: 3, collector: 3, local: 1, alley: 0 });

/**
 * The control kind of a junction from the classes of the streets that meet there (one entry per distinct street) and
 * the number of arms (a street running through counts two).
 * - a dead end, a bend (two arms) or only minor streets (local, alley): `yield`;
 * - an arterial meeting an arterial, collector or downtown street: `signal`; an arterial meeting only locals: `yield`
 *   (the local street gives way);
 * - downtown streets crossing each other (four arms or more): `signal`, and so does a downtown street crossing a collector;
 * - everything else (a downtown T, collectors with collectors or locals): all-way `stop`.
 */
export function junctionControl(classes, { arms = classes.length * 2, rank = CLASS_RANK } = {}) {
  const ranks = classes.map(c => rank[c] ?? 1).sort((a, b) => b - a);
  if (arms < 3 || classes.length < 2 || ranks[0] <= 1) return 'yield';
  if (ranks[0] >= 4) return ranks[1] >= 3 ? 'signal' : 'yield';
  if (ranks[1] >= 3 && arms >= 4) return 'signal';
  return 'stop';
}

// --- polyline helpers ------------------------------------------------------------------------------------------------

const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
function lengthOf(line) { let s = 0; for (let i = 1; i < line.length; i++) s += len(line[i - 1], line[i]); return s; }

/** The part of a polyline between arc distances `d0` and `d1` (vertices inside included). */
function slice(line, d0, d1) {
  const out = [];
  let at = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], l = len(a, b);
    const lo = at, hi = at + l;
    const lerp = d => { const t = l ? (d - lo) / l : 0; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; };
    if (hi >= d0 && lo <= d1 && l > 0) {
      const p = lerp(Math.max(d0, lo)), q = lerp(Math.min(d1, hi));
      if (!out.length || len(out[out.length - 1], p) > 1e-6) out.push(p);
      if (len(out[out.length - 1], q) > 1e-6) out.push(q);
    }
    at = hi;
  }
  return out;
}

/** The point at arc distance `d` along a polyline. */
function pointAt(line, d) {
  let at = 0;
  for (let i = 1; i < line.length; i++) {
    const l = len(line[i - 1], line[i]);
    if (d <= at + l || i === line.length - 1) {
      const t = l ? Math.min(1, Math.max(0, (d - at) / l)) : 0;
      return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
    }
    at += l;
  }
  return line[0];
}

const dirOf = (a, b) => { const l = len(a, b) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };

function segmentCross(p, p2, q, q2, tol) {
  const rx = p2[0] - p[0], rz = p2[1] - p[1], sx = q2[0] - q[0], sz = q2[1] - q[1];
  const denom = rx * sz - rz * sx;
  if (Math.abs(denom) < EPS) return null;
  const qpx = q[0] - p[0], qpz = q[1] - p[1];
  const t = (qpx * sz - qpz * sx) / denom, u = (qpx * rz - qpz * rx) / denom;
  const lr = Math.hypot(rx, rz), ls = Math.hypot(sx, sz);
  if (t * lr < -tol || t * lr > lr + tol || u * ls < -tol || u * ls > ls + tol) return null;
  return { t: Math.min(1, Math.max(0, t)), u: Math.min(1, Math.max(0, u)), x: p[0] + rx * t, z: p[1] + rz * t };
}

// --- the network -----------------------------------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {{ id: string, class: string, line: number[][] }[]} options.streets
 * @param {'right'|'left'} [options.driveOn]
 * @param {Record<string, object>} [options.profiles]   cross-sections by class (default `STREET_PROFILES`)
 * @param {number} [options.tolerance]   metres within which two street points are one junction (0.6)
 * @param {number} [options.stopGap]     metres from the crossing kerb to the lane end (the stop line and crosswalk, 2)
 * @param {number} [options.turnSpeed]   speed limit of a turning connector, m/s (5)
 * @param {number} [options.midBlockSpacing]  links longer than this get a mid-block crossing (110 m; 0 turns them off)
 * @param {number} [options.parkingMargin]  metres of kerb kept clear between the lane end and the first slot (1.5)
 * @param {(point: {x:number,z:number}) => any} [options.district]  `edge.district` from the link's mid point
 * @param {(classes: string[], info: { arms: number }) => string} [options.control]  override of `junctionControl`
 */
export function buildLaneNetwork({ streets, driveOn = 'right', profiles = STREET_PROFILES, tolerance = 0.6, stopGap = 2,
  turnSpeed = 5, midBlockSpacing = 110, parkingMargin = 1.5, district, control = junctionControl } = {}) {
  if (!Array.isArray(streets)) throw new TypeError('buildLaneNetwork needs streets');
  const sections = new Map();
  const sectionOf = cls => {
    if (!sections.has(cls)) sections.set(cls, analyseSection({ ...resolveSection(profiles[cls] ?? cls), id: cls }, { driveOn }));
    return sections.get(cls);
  };
  const clean = streets.map(s => ({ ...s, line: s.line.map(p => [p[0], p[1]]) })).filter(s => s.line.length >= 2);

  // 1. junction points: crossings and touches between different streets, plus every street end.
  const junctions = [];
  const junctionAt = (x, z) => {
    for (const j of junctions) if (Math.hypot(j.x - x, j.z - z) <= tolerance) return j;
    const j = { x: r3(x), z: r3(z), id: '', arms: [] };
    junctions.push(j);
    return j;
  };
  const stops = new Map(clean.map(s => [s.id, []]));
  const total = new Map();
  for (const s of clean) {
    const l = lengthOf(s.line);
    total.set(s.id, l);
    for (const [d, p] of [[0, s.line[0]], [l, s.line.at(-1)]]) stops.get(s.id).push({ d, junction: junctionAt(p[0], p[1]) });
  }
  const box = s => {
    const xs = s.line.map(p => p[0]), zs = s.line.map(p => p[1]);
    return [Math.min(...xs) - tolerance, Math.min(...zs) - tolerance, Math.max(...xs) + tolerance, Math.max(...zs) + tolerance];
  };
  const boxes = clean.map(box);
  const arcAt = (s, i, t) => { let d = 0; for (let k = 1; k <= i; k++) d += len(s.line[k - 1], s.line[k]); return d + t * len(s.line[i], s.line[i + 1]); };
  for (let a = 0; a < clean.length; a++) {
    for (let b = a + 1; b < clean.length; b++) {
      const A = boxes[a], B = boxes[b];
      if (A[2] < B[0] || B[2] < A[0] || A[3] < B[1] || B[3] < A[1]) continue;
      const sa = clean[a], sb = clean[b];
      for (let i = 0; i < sa.line.length - 1; i++) {
        for (let k = 0; k < sb.line.length - 1; k++) {
          const hit = segmentCross(sa.line[i], sa.line[i + 1], sb.line[k], sb.line[k + 1], tolerance);
          if (!hit) continue;
          const j = junctionAt(hit.x, hit.z);
          stops.get(sa.id).push({ d: arcAt(sa, i, hit.t), junction: j });
          stops.get(sb.id).push({ d: arcAt(sb, k, hit.u), junction: j });
        }
      }
    }
  }
  junctions.sort((p, q) => p.z - q.z || p.x - q.x);
  for (const j of junctions) j.id = `j:${j.x}:${j.z}`;

  // 2. links: the stretch of a street between two consecutive stops.
  const links = [];
  for (const s of clean) {
    const list = stops.get(s.id).sort((p, q) => p.d - q.d);
    const merged = [];
    for (const stop of list) {
      const last = merged.at(-1);
      if (last && (last.junction === stop.junction || stop.d - last.d < 1e-6)) continue;
      merged.push(stop);
    }
    for (let k = 1; k < merged.length; k++) {
      const a = merged[k - 1], b = merged[k];
      const line = slice(s.line, a.d, b.d);
      if (line.length < 2) continue;
      line[0] = [a.junction.x, a.junction.z];
      line[line.length - 1] = [b.junction.x, b.junction.z];
      const link = { id: `${s.id}#${k - 1}`, street: s.id, class: s.class, from: a.junction, to: b.junction, line, length: lengthOf(line) };
      links.push(link);
      a.junction.arms.push({ link, end: 'start', class: s.class, out: dirOf(line[0], line[1]) });
      b.junction.arms.push({ link, end: 'end', class: s.class, out: dirOf(line.at(-1), line.at(-2)) });
    }
  }

  // 3. each junction: control kind and the stand-off of every arm from the crossing kerbs.
  for (const j of junctions) {
    const byStreet = new Map(j.arms.map(a => [a.link.street, a.class]));
    j.classes = [...byStreet.values()];
    j.control = control(j.classes, { arms: j.arms.length });
    for (const arm of j.arms) {
      let stand = j.arms.length === 1 ? 4 : 0;
      for (const other of j.arms) {
        if (other === arm) continue;
        const cross = Math.abs(arm.out[0] * other.out[1] - arm.out[1] * other.out[0]);
        if (cross < 0.17) continue;                          // the street's own other arm, or a near-parallel one, opens no box
        const half = sectionOf(other.class).kerbToKerb / 2;
        stand = Math.max(stand, half / Math.max(cross, 0.45) + stopGap);
      }
      if (j.arms.length >= 2 && stand === 0) stand = stopGap;
      arm.stand = stand;
    }
  }
  for (const link of links) {
    const a = link.from.arms.find(x => x.link === link && x.end === 'start'), b = link.to.arms.find(x => x.link === link && x.end === 'end');
    const room = link.length * 0.8;
    if (a.stand + b.stand > room) { const k = room / (a.stand + b.stand); a.stand *= k; b.stand *= k; }
    link.standStart = a.stand;
    link.standEnd = b.stand;
  }

  // 4. lanes, parking runs, sidewalks.
  const nodes = [], edges = [], laneById = new Map(), parking = [], sidewalks = [], spawns = [];
  const flipOf = driveOn === 'left' ? -1 : 1;
  const laneRef = (link, direction, index) => `lane:${link.id}:${direction > 0 ? 'f' : 'b'}${index}`;
  for (const link of links) {
    const info = sectionOf(link.class);
    const speed = info.speed ?? 11;
    const district_ = district?.({ x: (link.from.x + link.to.x) / 2, z: (link.from.z + link.to.z) / 2 });
    link.lanes = [];
    const d0 = link.standStart, d1 = link.length - link.standEnd;
    const strips = info.strips.flatMap(strip => {
      if (strip.kind !== 'lane') return [];
      if (strip.direction === 0) return [{ ...strip, direction: 1, mid: strip.mid - strip.width / 4, lane: 0 }, { ...strip, direction: -1, mid: strip.mid + strip.width / 4, lane: 0 }];
      return [strip];
    });
    const perDirection = d => strips.filter(s => s.direction === d).length;
    for (const strip of strips) {
      const direction = strip.direction;          // +1 runs along the link (analyseSection already mirrors for driveOn)
      let path = offsetPolyline(link.line, strip.mid);
      path = slice(path, Math.min(d0, lengthOf(path) / 2 - 0.5), Math.max(lengthOf(path) - link.standEnd, lengthOf(path) / 2 + 0.5));
      if (direction < 0) path = path.slice().reverse();
      if (path.length < 2) continue;
      const startJ = direction > 0 ? link.from : link.to, endJ = direction > 0 ? link.to : link.from;
      const id = laneRef(link, direction, strip.lane);
      const start = { id: `${id}:start`, x: r3(path[0][0]), z: r3(path[0][1]), intersection: startJ.id };
      const end = { id: `${id}:end`, x: r3(path.at(-1)[0]), z: r3(path.at(-1)[1]), intersection: endJ.id };
      const dir = dirOf(path.at(-2), path.at(-1)), dir0 = dirOf(path[0], path[1]);
      const major = Math.abs(dir[0]) >= Math.abs(dir[1]) ? 'x' : 'z';
      const edge = { id, kind: 'lane', from: start.id, to: end.id, path: path.map(p => ({ x: r3(p[0]), z: r3(p[1]) })),
        direction: dir.map(r3), startDirection: dir0.map(r3), speedLimit: speed, class: link.class, link: link.id, street: link.street,
        laneIndex: strip.lane, lanes: perDirection(direction), axis: major, sign: Math.sign(dir[major === 'x' ? 0 : 1]), width: strip.width };
      if (district_ !== undefined) edge.district = district_;
      nodes.push(start, end);
      edges.push(edge);
      laneById.set(id, { edge, start, end, link });
      link.lanes.push({ id, direction, index: strip.lane });
      endJ.arms.find(a => a.link === link).lanesIn = [...(endJ.arms.find(a => a.link === link).lanesIn ?? []), id];
      startJ.arms.find(a => a.link === link).lanesOut = [...(startJ.arms.find(a => a.link === link).lanesOut ?? []), id];
      const mid = Math.floor(path.length / 2);
      spawns.push({ lane: id, position: [r3((path[mid - 1][0] + path[mid][0]) / 2), 0, r3((path[mid - 1][1] + path[mid][1]) / 2)],
        yaw: r3(Math.atan2(dir[0], dir[1])) });
    }
    // Parking strips: the centre line of each, trimmed back from the junctions, running the way the adjacent lane runs.
    for (const strip of info.strips) {
      if (strip.kind === 'parking') {
        const toward = strip.side === 'left' ? -1 : 1;     // travel on the left of the axis runs against the link
        const direction = toward * flipOf;
        let path = offsetPolyline(link.line, strip.mid);
        const lp = lengthOf(path);
        const a = link.standStart + parkingMargin, b = lp - link.standEnd - parkingMargin;
        if (b - a < 2) continue;
        path = slice(path, a, b);
        if (direction < 0) path.reverse();
        parking.push({ id: `park:${link.id}:${strip.side}`, link: link.id, street: link.street, class: link.class, side: strip.side,
          direction, width: strip.width, from: path[0].map(r3), to: path.at(-1).map(r3), points: path.map(p => p.map(r3)),
          length: r2(lengthOf(path)), lane: laneRef(link, direction, Math.max(0, perDirection(direction) - 1)),
          ...(district_ !== undefined ? { district: district_ } : {}) });
      } else if (strip.kind === 'sidewalk') {
        const path = offsetPolyline(link.line, strip.mid);
        sidewalks.push({ id: `walk:${link.id}:${strip.side}`, link: link.id, side: strip.side, width: strip.width, offset: r3(strip.mid),
          class: link.class, points: path.map(p => p.map(r3)), kerbOffset: r3(strip.mid > 0 ? info.kerb.left : info.kerb.right) });
      }
    }
  }

  // 5. connectors: lane to lane at every junction.
  const intersections = [];
  const heading = e => e.direction;
  for (const j of junctions) {
    const inter = { id: j.id, x: j.x, z: j.z, incoming: [], outgoing: [], mode: j.control, control: j.control, classes: j.classes,
      arms: j.arms.length, standoff: r2(Math.max(0, ...j.arms.map(a => a.stand))) };
    if (j.arms.length === 1) inter.turnaround = true;
    for (const arm of j.arms) { inter.incoming.push(...(arm.lanesIn ?? [])); inter.outgoing.push(...(arm.lanesOut ?? [])); }
    intersections.push(inter);
    const approach = new Map();                                // arm -> incoming lane ids by lane index
    for (const arm of j.arms) approach.set(arm, (arm.lanesIn ?? []).map(id => laneById.get(id)).sort((p, q) => p.edge.laneIndex - q.edge.laneIndex));
    for (const entryArm of j.arms) {
      const incoming = approach.get(entryArm);
      for (const entry of incoming) {
        const [dx, dz] = heading(entry.edge);
        for (const exitArm of j.arms) {
          const outgoing = (exitArm.lanesOut ?? []).map(id => laneById.get(id)).sort((p, q) => p.edge.laneIndex - q.edge.laneIndex);
          if (!outgoing.length) continue;
          const uTurn = exitArm === entryArm;
          if (uTurn && !inter.turnaround) continue;
          const [ex, ez] = uTurn ? [-dx, -dz] : outgoing[0].edge.startDirection;
          const cross = dx * ez - dz * ex, dot = dx * ex + dz * ez;
          const turn = uTurn ? 'left' : (Math.abs(cross) < 0.26 && dot > 0) ? 'straight' : cross > 0 ? 'right' : 'left';
          const n = incoming.length, m = outgoing.length, k = entry.edge.laneIndex;
          // Without a through exit (a T, a bend) every lane has to turn: the inner half left, the outer half right.
          const [hx, hz] = entry.edge.direction;
          const turnsOf = o => { const c = hx * o.out[1] - hz * o.out[0]; return Math.abs(c) < 0.26 && hx * o.out[0] + hz * o.out[1] > 0 ? 'straight' : c > 0 ? 'right' : 'left'; };
          const others = j.arms.filter(o => o !== entryArm).map(turnsOf);
          const hasLeft = others.includes('left'), hasRight = others.includes('right');
          const through = others.includes('straight');
          const exits = Array.from({ length: m }, (_, i) => i);
          let targets;
          if (uTurn) targets = [Math.min(k, m - 1)];
          else if (turn === 'left') targets = through ? (k === 0 || n === 1 ? [0] : []) : (n === 1 || !hasRight || k < n / 2 ? exits : []);
          else if (turn === 'right') targets = through ? (k === n - 1 || n === 1 ? [m - 1] : []) : (n === 1 || !hasLeft || k >= n / 2 ? exits : []);
          else {
            const want = Math.min(k, m - 1);
            targets = [...new Set([want, want - 1, want + 1].filter(t => t >= 0 && t < m))];
            if (n > m && k >= m) targets = [m - 1];
          }
          for (const t of targets) {
            const exit = outgoing[t] ?? outgoing[0];
            if (!exit) continue;
            const a = [entry.end.x, entry.end.z], b = [exit.start.x, exit.start.z];
            let ctl;
            if (uTurn) ctl = [a[0] + dx * 6, a[1] + dz * 6];
            else if (turn === 'straight') ctl = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
            else {
              const hit = segmentCross(a, [a[0] + dx * 400, a[1] + dz * 400], b, [b[0] - ex * 400, b[1] - ez * 400], 0);
              ctl = hit && Math.hypot(hit.x - a[0], hit.z - a[1]) < 80 ? [hit.x, hit.z] : [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
            }
            const shift = Math.abs(t - Math.min(k, m - 1));
            edges.push({ id: `turn:${entry.edge.id}:${exit.edge.id}`, kind: 'connector', from: entry.end.id, to: exit.start.id,
              intersection: j.id, turn, uTurn, fromLane: k, toLane: t, laneShift: turn === 'straight' ? shift : 0,
              speedLimit: turn === 'straight' ? Math.min(entry.edge.speedLimit, exit.edge.speedLimit) : turnSpeed,
              control: ctl.map(r3), path: turn === 'straight' && !shift ? [a, b] : [a, ctl.map(r3), b] });
          }
        }
      }
    }
  }

  // 6. walker graph: crossings at every junction arm (controlled when the junction has a signal) and mid-block on long links.
  const walkNodes = new Map(), walkEdges = [];
  const wnode = (x, z) => { const id = `w:${r2(x)}:${r2(z)}`; if (!walkNodes.has(id)) walkNodes.set(id, { id, x: r2(x), z: r2(z) }); return id; };
  const cutWalk = (link, from, to, side) => {
    const w = sidewalks.find(s => s.link === link.id && s.side === side);
    if (!w) return null;
    return slice(w.points, from, to);
  };
  for (const link of links) {
    const info = sectionOf(link.class);
    const sides = ['left', 'right'].filter(side => sidewalks.some(s => s.link === link.id && s.side === side));
    const cuts = [link.standStart, link.length - link.standEnd];
    const mids = midBlockSpacing > 0 && link.length > midBlockSpacing
      ? Array.from({ length: Math.floor(link.length / midBlockSpacing) }, (_, i) => link.length * (i + 1) / (Math.floor(link.length / midBlockSpacing) + 1)) : [];
    const marks = [cuts[0], ...mids, cuts[1]];
    for (const side of sides) {
      for (let i = 1; i < marks.length; i++) {
        const path = cutWalk(link, marks[i - 1], marks[i], side);
        if (path?.length > 1) walkEdges.push({ kind: 'sidewalk', link: link.id, side, width: sidewalks.find(w => w.link === link.id && w.side === side).width, a: wnode(...path[0]), b: wnode(...path.at(-1)), points: path.map(p => p.map(r2)) });
      }
    }
    if (sides.length === 2) {
      for (const [n, at] of mids.entries()) {
        const l = pointAt(sidewalks.find(s => s.link === link.id && s.side === 'left').points, at);
        const r = pointAt(sidewalks.find(s => s.link === link.id && s.side === 'right').points, at);
        walkEdges.push({ kind: 'crossing', id: `mid:${link.id}:${n}`, link: link.id, midBlock: true, controlled: false, a: wnode(...l), b: wnode(...r), width: info.kerbToKerb });
      }
    }
  }
  // Junctions: a crossing over every arm (controlled when the junction has a signal) and a corner path round every block
  // corner, from the clockwise side of one arm to the anticlockwise side of the next. A dead end is capped across its end.
  for (const j of junctions) {
    const ring = j.arms.map(arm => {
      const link = arm.link, at = arm.end === 'start' ? link.standStart : link.length - link.standEnd;
      const lw = sidewalks.find(s => s.link === link.id && s.side === 'left'), rw = sidewalks.find(s => s.link === link.id && s.side === 'right');
      if (!lw || !rw) return null;
      const l = wnode(...pointAt(lw.points, at)), r = wnode(...pointAt(rw.points, at));
      // seen from the junction along `out`, the link's right is the arm's right when the arm starts at the junction
      return { arm, angle: Math.atan2(arm.out[1], arm.out[0]), right: arm.end === 'start' ? r : l, left: arm.end === 'start' ? l : r, a: l, b: r };
    }).filter(Boolean).sort((p, q) => p.angle - q.angle);
    for (const [i, entry] of ring.entries()) {
      if (j.arms.length >= 2) {
        walkEdges.push({ kind: 'crossing', id: j.id, link: entry.arm.link.id, junction: j.id, controlled: j.control === 'signal', a: entry.a, b: entry.b,
          width: sectionOf(entry.arm.class).kerbToKerb });
      }
      const next = ring[(i + 1) % ring.length];
      if (ring.length === 1 || next !== entry) walkEdges.push({ kind: 'corner', junction: j.id, a: entry.right, b: next.left });
    }
  }

  const stats = { junctions: junctions.length, links: links.length, lanes: edges.filter(e => e.kind === 'lane').length,
    connectors: edges.filter(e => e.kind === 'connector').length, parkingRuns: parking.length,
    control: { signal: 0, stop: 0, yield: 0 } };
  for (const j of junctions) stats.control[j.control]++;
  return {
    graph: { nodes, edges, intersections }, spawns, parking, sidewalks,
    walk: { nodes: [...walkNodes.values()], edges: walkEdges },
    junctions: junctions.map(j => ({ id: j.id, x: j.x, z: j.z, control: j.control, classes: j.classes, arms: j.arms.length })),
    links: links.map(l => ({ id: l.id, street: l.street, class: l.class, from: l.from.id, to: l.to.id, length: r2(l.length),
      lanes: l.lanes.map(x => x.id), standStart: r2(l.standStart), standEnd: r2(l.standEnd), line: l.line })),
    stats,
  };
}
