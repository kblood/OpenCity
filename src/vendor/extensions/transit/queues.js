// Waiting passengers at a stop, simulated lazily: nothing runs while nobody looks, and the count catches up in closed form
// the next time someone asks (a bus arrives, the player walks up). Cost per stop per frame is zero.
import { demandAt } from './service.js';

export function createQueues({ random, capacity = 40 } = {}) {
  const queues = new Map();
  return {
    queues,
    /** The queue of a stop, brought up to `now`. `stop.rate` is passengers per minute at demand 1. */
    get(stop, now, hour) {
      let q = queues.get(stop.id);
      if (!q) { q = { id: stop.id, count: 0, t: now, cap: stop.capacity ?? capacity }; queues.set(stop.id, q); }
      const dt = now - q.t;
      if (dt > 0) {
        const rate = (stop.rate ?? 1.5) / 60 * demandAt(hour);
        q.count = Math.min(q.cap, q.count + random.round(rate * dt));
        q.t = now;
      }
      return q;
    },
    /** Take up to `n` people from a queue (they board). */
    take(q, n) { const took = Math.max(0, Math.min(q.count, n)); q.count -= took; return took; },
    add(q, n) { q.count = Math.min(q.cap, q.count + n); },
  };
}

/** How many of `load` passengers get off at a stop with `remaining` more stops on the leg. */
export function alightingCount(load, remaining, random) {
  if (load <= 0) return 0;
  if (remaining <= 0) return load;
  const fraction = Math.min(0.55, 1.35 / (remaining + 1));
  return Math.min(load, random.round(load * fraction));
}

/** Seconds a stop takes: the timetable dwell, longer when many people use the doors. */
export function dwellFor({ nominal, boarding, alighting, doors = 2, perPassenger = 1.1, min = 0, max = 60 }) {
  const traffic = (boarding + alighting) * perPassenger / Math.max(1, doors);
  return Math.min(max, Math.max(nominal, min, 4 + traffic));
}
