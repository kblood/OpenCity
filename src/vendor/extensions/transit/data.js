// The transit network as data: stops, lines, service, vehicles. Everything a world layout (W0) or a game replaces.
//
//   {
//     "schema": "gamesystems.transit.v1",
//     "stops": [{ "id": "central", "name": "Central", "at": [0, 0], "kind": "bus" | "station", "rate": 1.5 }],
//     "lines": [{
//       "id": "B1", "name": "Downtown Loop", "mode": "bus" | "metro" | "tram", "color": "#e0a030",
//       "service": { "day": 70, "night": 140, "peak": 50 },           // headway seconds, null = no service in that period
//       "vehicle": { "length": 11, "capacity": 40, "cruise": 11, "accel": 1.1, "brake": 1.8, "cars": 1 },
//       "loop": true | false,                                         // one closed leg, or out and back
//       "stops": ["central", "..."],                                  // ids, in order, outward leg
//       "return": ["..."],                                            // optional: the return leg's own stops (the other side of the road)
//       "path": [[x, z], [x, y, z], ...],                              // optional: the centreline (rail); roads are resolved by the game
//       "track": 1.9                                                  // rail: offset of each direction from the centreline
//     }]
//   }
import { createPath, curveSpeedLimit } from './path.js';
import { buildCycleProfile } from './profile.js';
import { createBlocks } from './blocks.js';

export const SCHEMA = 'gamesystems.transit.v1';

const MODES = {
  bus: { drive: 'external', cruise: 11, accel: 1.1, brake: 1.9, length: 11, capacity: 38, cars: 1, dwell: 14, layover: 25 },
  metro: { drive: 'internal', cruise: 17, accel: 1.1, brake: 1.2, length: 26, capacity: 160, cars: 3, dwell: 18, layover: 35 },
  tram: { drive: 'internal', cruise: 11, accel: 1.0, brake: 1.4, length: 18, capacity: 90, cars: 2, dwell: 14, layover: 25 },
};

export function validate(def) {
  const errors = [];
  if (!def || def.schema !== SCHEMA) errors.push(`schema must be ${SCHEMA}`);
  const stops = new Map();
  for (const stop of def?.stops ?? []) {
    if (!stop.id) errors.push('stop without id');
    else if (stops.has(stop.id)) errors.push(`duplicate stop ${stop.id}`);
    if (!Array.isArray(stop.at) || stop.at.length < 2) errors.push(`stop ${stop.id}: at must be [x, z]`);
    stops.set(stop.id, stop);
  }
  const ids = new Set();
  for (const line of def?.lines ?? []) {
    if (!line.id) errors.push('line without id');
    else if (ids.has(line.id)) errors.push(`duplicate line ${line.id}`);
    ids.add(line.id);
    if (!MODES[line.mode]) errors.push(`line ${line.id}: unknown mode ${line.mode}`);
    if (!Array.isArray(line.stops) || line.stops.length < 2) errors.push(`line ${line.id}: needs at least two stops`);
    for (const id of [...(line.stops ?? []), ...(line.return ?? [])]) if (!stops.has(id)) errors.push(`line ${line.id}: unknown stop ${id}`);
    if (!line.service || typeof line.service !== 'object') errors.push(`line ${line.id}: service required`);
  }
  return errors;
}

/** Walk forward from `from` for the closest point of the path to (x, z): stops on a leg are in route order. */
export function projectForward(path, x, z, from = 0, within = Infinity) {
  let best = null;
  for (const seg of path.segments) {
    if (seg.start + seg.size < from) continue;
    if (seg.start > from + within) break;
    const t = Math.min(1, Math.max(0, ((x - seg.a.x) * (seg.b.x - seg.a.x) + (z - seg.a.z) * (seg.b.z - seg.a.z)) / seg.size ** 2));
    const s = Math.max(from, seg.start + seg.size * t);
    const p = path.at(s);
    const d = Math.hypot(x - p.x, z - p.z);
    if (!best || d < best.distance - 1e-6) best = { s, distance: d };
  }
  return best ?? { s: from, distance: Infinity };
}

/**
 * Compile a definition into runnable lines. `resolve(line, leg) -> points` supplies the centreline for lines without a `path`
 * (roads, from the game's lane graph); it may return one list per leg (a loop has one leg, out-and-back two).
 */
export function compile(def, { resolve } = {}) {
  const errors = validate(def);
  if (errors.length) throw new Error(`Invalid transit data: ${errors.join('; ')}`);
  const stops = new Map(def.stops.map(stop => [stop.id, { kind: 'bus', rate: 1.5, ...stop, at: [...stop.at], lines: [] }]));
  const lines = [];
  for (const raw of def.lines) {
    const base = MODES[raw.mode];
    const vehicle = { ...base, ...(raw.vehicle ?? {}) };
    const drive = raw.drive ?? base.drive;
    const track = raw.track ?? 0;
    // leg geometry
    let legPaths;
    if (raw.path) {
      if (raw.loop) legPaths = [createPath(raw.path, { closed: true })];
      else {
        const centre = createPath(raw.path);
        legPaths = [centre.offset(track), centre.reversed().offset(track)];
      }
    } else {
      const resolved = resolve?.(raw, def);
      if (!resolved) throw new Error(`Line ${raw.id} has no path and the game gave none`);
      const lists = Array.isArray(resolved[0]?.[0]) || typeof resolved[0]?.[0] === 'object' ? resolved : [resolved];
      legPaths = lists.map(points => createPath(points, { closed: Boolean(raw.loop) }));
    }
    const ordered = raw.loop ? [...raw.stops, raw.stops[0]] : raw.stops;
    const legStopIds = raw.loop ? [ordered] : [raw.stops, raw.return ?? [...raw.stops].reverse()];
    const legs = legPaths.map((path, li) => {
      const ids = legStopIds[Math.min(li, legStopIds.length - 1)];
      const placed = [];
      let from = 0;
      ids.forEach((id, i) => {
        const stop = stops.get(id);
        const hit = projectForward(path, stop.at[0], stop.at[1], from);
        // the loop closes on the first stop: it sits one lap after the first
        let s = hit.s;
        if (raw.loop && i === ids.length - 1) s = placed[0].s + path.length;
        placed.push({ id, s, offset: hit.distance, name: stop.name ?? id, dwell: raw.dwell?.[id] ?? stop.dwell });
        from = Math.min(path.length, s + 8);
      });
      const curve = drive === 'internal' ? curveSpeedLimit(path, { lateral: raw.lateral ?? 1.2, vmax: vehicle.cruise }) : null;
      const blocks = drive === 'internal' ? createBlocks({ length: path.length, blockLength: raw.blockLength ?? 120 }) : null;
      return { path, stops: placed, curve, blocks, closed: path.closed };
    });
    const profile = buildCycleProfile({
      legs: legs.map(leg => ({ stops: leg.stops, id: leg.id })),
      accel: vehicle.accel, brake: vehicle.brake, cruise: vehicle.cruise, dwell: vehicle.dwell, layover: vehicle.layover,
    });
    const line = {
      id: raw.id, name: raw.name ?? raw.id, mode: raw.mode, color: raw.color ?? '#cccccc', headsign: raw.headsign,
      drive, loop: Boolean(raw.loop), service: raw.service, vehicle, fare: raw.fare, legs, profile, raw,
    };
    lines.push(line);
    for (const id of new Set([...raw.stops, ...(raw.return ?? [])])) stops.get(id).lines.push(line.id);
  }
  return { schema: SCHEMA, id: def.id ?? 'transit', stops, lines, byId: new Map(lines.map(line => [line.id, line])), periods: def.periods };
}
