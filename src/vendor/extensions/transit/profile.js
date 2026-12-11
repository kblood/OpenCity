// The nominal timetable of one vehicle cycle: dwell at a stop, a trapezoid move to the next, dwell, ... and a transfer to the
// other track at a terminus. It is closed-form, so a vehicle that nobody is looking at costs one binary search to place.
//
//   const profile = buildCycleProfile({ legs: [{ id: 'out', stops: [{ id: 'A', s: 0, dwell: 15 }, { id: 'B', s: 400 }] }, ...],
//     accel: 1.1, brake: 1.3, cruise: 15 });
//   profile.at(elapsed) -> { kind: 'dwell' | 'move' | 'transfer', leg, s, v, stop, ... }
//   profile.timeAtS(leg, s) -> the elapsed time at which the timetable has the vehicle at s
//   profile.stops -> [{ leg, index, global, id, s, arrive, depart, dwell, role }]

/** One move of `distance` metres from rest to rest: accelerate, cruise (if the distance allows), brake. */
export function moveProfile(distance, vmax, accel, brake) {
  const d = Math.max(0, distance);
  let v = vmax;
  if (v * v / (2 * accel) + v * v / (2 * brake) > d) v = Math.sqrt(2 * d * accel * brake / (accel + brake));
  const dUp = v * v / (2 * accel), dDown = v * v / (2 * brake);
  const tUp = v / accel, tDown = v / brake;
  const cruise = v > 0 ? Math.max(0, d - dUp - dDown) : 0;
  const tCruise = v > 0 ? cruise / v : 0;
  return { distance: d, v, accel, brake, dUp, dDown, dCruise: cruise, tUp, tCruise, tDown, total: tUp + tCruise + tDown };
}

/** Distance covered and speed `t` seconds into a move. */
export function moveAt(m, t) {
  if (t <= 0) return { ds: 0, v: 0 };
  if (t >= m.total) return { ds: m.distance, v: 0 };
  if (t < m.tUp) return { ds: 0.5 * m.accel * t * t, v: m.accel * t };
  if (t < m.tUp + m.tCruise) return { ds: m.dUp + m.v * (t - m.tUp), v: m.v };
  const td = t - m.tUp - m.tCruise;
  return { ds: m.dUp + m.dCruise + m.v * td - 0.5 * m.brake * td * td, v: Math.max(0, m.v - m.brake * td) };
}

/** Seconds into a move at which `ds` metres have been covered. */
export function moveTimeAt(m, ds) {
  if (ds <= 0) return 0;
  if (ds >= m.distance) return m.total;
  if (ds <= m.dUp) return Math.sqrt(2 * ds / m.accel);
  if (ds <= m.dUp + m.dCruise) return m.tUp + (ds - m.dUp) / m.v;
  const rest = ds - m.dUp - m.dCruise;
  return m.tUp + m.tCruise + (m.v - Math.sqrt(Math.max(0, m.v * m.v - 2 * m.brake * rest))) / m.brake;
}

export function buildCycleProfile({ legs, accel = 1, brake = 1.2, cruise = 10, dwell = 12, layover = 18 }) {
  const segments = [], stops = [];
  let t = 0, global = 0;
  legs.forEach((leg, li) => {
    const speed = leg.cruise ?? cruise;
    leg.stops.forEach((stop, i) => {
      const last = i === leg.stops.length - 1;
      const role = i === 0 ? 'start' : last ? 'end' : 'mid';
      const wait = stop.dwell ?? dwell;
      const event = { leg: li, index: i, global: global++, id: stop.id, s: stop.s, arrive: t, depart: t + wait, dwell: wait, role };
      stops.push(event);
      segments.push({ kind: 'dwell', t0: t, t1: t + wait, leg: li, s0: stop.s, s1: stop.s, stop: event.global, index: i });
      t += wait;
      if (last) return;
      const next = leg.stops[i + 1];
      const m = moveProfile(next.s - stop.s, leg.cruise ?? speed, accel, brake);
      segments.push({ kind: 'move', t0: t, t1: t + m.total, leg: li, s0: stop.s, s1: next.s, m, stop: event.global + 1, index: i });
      t += m.total;
    });
    if (li < legs.length - 1) {
      segments.push({ kind: 'transfer', t0: t, t1: t + layover, leg: li, s0: leg.stops.at(-1).s, s1: legs[li + 1].stops[0].s, stop: global });
      t += layover;
    }
  });
  const duration = t;

  function segmentAt(e) {
    let lo = 0, hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segments[mid].t0 <= e) lo = mid; else hi = mid - 1;
    }
    return segments[lo];
  }

  return {
    duration, segments, stops, legs: legs.map(leg => leg.stops),
    /** Where the timetable has the vehicle `e` seconds into its cycle. */
    at(e, out = {}) {
      const clamped = Math.min(duration, Math.max(0, e));
      const segment = segmentAt(clamped);
      out.kind = segment.kind;
      out.leg = segment.leg;
      out.stop = segment.stop;
      out.index = segment.index;
      out.done = e >= duration;
      if (segment.kind === 'move') {
        const { ds, v } = moveAt(segment.m, clamped - segment.t0);
        out.s = segment.s0 + ds;
        out.v = v;
        out.progress = segment.t1 > segment.t0 ? (clamped - segment.t0) / (segment.t1 - segment.t0) : 1;
      } else {
        out.s = segment.s0;
        out.v = 0;
        out.progress = segment.t1 > segment.t0 ? (clamped - segment.t0) / (segment.t1 - segment.t0) : 1;
      }
      out.segment = segment;
      return out;
    },
    /** Elapsed time at which the timetable first has the vehicle at `s` on `leg` (null if the leg never reaches it). */
    timeAtS(leg, s) {
      let last = null;
      for (const segment of segments) {
        if (segment.leg !== leg || segment.kind === 'transfer') continue;
        if (segment.kind === 'dwell') {
          if (Math.abs(segment.s0 - s) < 1e-6) return segment.t0;
          continue;
        }
        if (s >= segment.s0 - 1e-6 && s <= segment.s1 + 1e-6) return segment.t0 + moveTimeAt(segment.m, s - segment.s0);
        last = segment;
      }
      return last ? last.t1 : null;
    },
    /** The next stop event at or after elapsed time `e` (arrival not yet reached), or null. */
    nextArrival(e) { return stops.find(stop => stop.arrive >= e - 1e-9) ?? null; },
  };
}
