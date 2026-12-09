// GameSystems business extension: customer flow. Pure state, no bodies: the host spawns a person for each customer it is
// shown, walks them to `goal`, and tells the flow when they arrive (or when their body is gone).
//   arriving -> queued -> served -> leaving     the normal visit
//   (any)    -> fled                            a robbery or gunfire scatters them
// The flow decides who is where in the queue and how long service takes; the sale is counted when service ends.
const lerpCurve = (curve, hour) => {
  for (let i = 1; i < curve.length; i++) {
    if (hour <= curve[i][0]) {
      const [h0, v0] = curve[i - 1], [h1, v1] = curve[i];
      return v0 + (v1 - v0) * ((hour - h0) / Math.max(1e-6, h1 - h0));
    }
  }
  return curve.at(-1)[1];
};
export const FLOW_TIERS = Object.freeze({ MINIMAL: 1, LOW: 2, MEDIUM: 3, HIGH: 4 });

/**
 * slot: the business slot (entrances, queue, counters, customers). def: the type's `flow`. random(): [0,1).
 * Options: capacity (max customers at once), pick(random) -> an item id the customer buys.
 */
export function createCustomerFlow({ slot, def, random = Math.random, capacity = 3, pick = () => null }) {
  const customers = [];
  let serial = 0, untilArrival = def.interval * (0.4 + random() * 0.6), serving = null;
  const queuePoints = slot.queue?.length ? slot.queue : [slot.counters?.[0]?.position ?? slot.entrances?.[0]?.position ?? [0, 0, 0]];
  const entry = slot.entrances?.[0]?.position ?? queuePoints.at(-1);
  const browse = slot.customers?.length ? slot.customers : [];
  const events = [];
  const point = p => ({ x: p[0], y: p[1] ?? 0, z: p[2] });
  const api = {
    get customers() { return customers; },
    get cap() { return capacity; },
    setCapacity(n) { capacity = Math.max(0, n | 0); },
    get queueLength() { return customers.filter(c => c.phase === 'queued' || c.phase === 'served').length; },
    get serving() { return serving; },
    /** Arrival rate multiplier for the hour (0 when nobody comes). */
    demand: hour => lerpCurve(def.curve, ((hour % 24) + 24) % 24),
    /**
     * Advance. open: is the business trading; hour: time of day; scared: customers flee.
     * Returns the events of this step: arrive, queue, serve, sale, leave, flee, gone.
     */
    step(dt, { open = true, hour = 12, scared = false } = {}) {
      events.length = 0;
      if (scared) api.scatter();
      if (open && customers.filter(c => c.phase !== 'leaving' && c.phase !== 'fled').length < capacity) {
        const demand = api.demand(hour);
        if (demand > 0.02) {
          untilArrival -= dt * demand;
          if (untilArrival <= 0) {
            untilArrival = def.interval * (0.6 + random() * 0.9);
            const customer = { id: `${slot.id}#${++serial}`, phase: 'arriving', goal: point(entry), age: 0, timer: 0, item: pick(random), queueIndex: -1,
              patience: def.patience * (0.7 + random() * 0.6), seed: random() };
            customers.push(customer);
            events.push({ type: 'arrive', customer });
          }
        }
      }
      for (const customer of customers) customer.age += dt;
      // Queue order: whoever has waited longest is nearest the counter. The player is not in this queue (they are served on demand).
      const waiting = customers.filter(c => c.phase === 'queued' || c.phase === 'served');
      if (!open) for (const c of customers) if (c.phase === 'arriving' || c.phase === 'queued') { c.phase = 'leaving'; c.goal = point(entry); events.push({ type: 'leave', customer: c, reason: 'closed' }); }
      if (serving && serving.phase !== 'served') serving = null;
      if (!serving) {
        const next = waiting.find(c => c.phase === 'queued' && c.queueIndex === 0);
        if (next) {
          next.phase = 'served';
          next.timer = def.serve[0] + random() * (def.serve[1] - def.serve[0]);
          serving = next;
          events.push({ type: 'serve', customer: next });
        }
      } else {
        serving.timer -= dt;
        if (serving.timer <= 0) {
          const done = serving;
          serving = null;
          done.phase = 'leaving';
          done.goal = point(entry);
          events.push({ type: 'sale', customer: done, item: done.item });
          events.push({ type: 'leave', customer: done, reason: 'served' });
        }
      }
      for (const c of customers) {
        if (c.phase === 'queued' && c.timer === 0) { /* patience counts from joining the queue */ c.waited = (c.waited ?? 0) + dt; }
        if (c.phase === 'queued' && c.waited > c.patience && c.queueIndex > 0) {
          c.phase = 'leaving'; c.goal = point(entry); events.push({ type: 'leave', customer: c, reason: 'impatient' });
        }
      }
      let index = 0;
      for (const c of customers) if (c.phase === 'queued' || c.phase === 'served') { c.queueIndex = index; c.goal = point(queuePoints[Math.min(index, queuePoints.length - 1)]); index++; }
      return events;
    },
    /** The body of `customer` reached its goal. */
    arrived(id) {
      const c = customers.find(x => x.id === id);
      if (!c) return;
      if (c.phase === 'arriving') {
        if (customers.filter(x => x.phase === 'queued' || x.phase === 'served').length >= queuePoints.length + 2) {
          c.phase = 'leaving'; c.goal = point(entry); events.push({ type: 'leave', customer: c, reason: 'full' });
        } else { c.phase = 'queued'; c.waited = 0; c.queueIndex = 99; events.push({ type: 'queue', customer: c }); }
      } else if (c.phase === 'leaving' || c.phase === 'fled') api.remove(id, 'gone');
    },
    /** The body is gone (despawned by the city, or finished leaving). */
    remove(id, reason = 'gone') {
      const i = customers.findIndex(x => x.id === id);
      if (i < 0) return false;
      const [c] = customers.splice(i, 1);
      if (serving === c) serving = null;
      events.push({ type: 'gone', customer: c, reason });
      return true;
    },
    /** Everyone runs: a robbery, gunfire. They flee from `from` (a point) and are removed when they get away. */
    scatter(from = null) {
      for (const c of customers) if (c.phase !== 'fled') { c.phase = 'fled'; c.from = from; events.push({ type: 'flee', customer: c }); }
      serving = null;
    },
    clear() { customers.length = 0; serving = null; },
    get lastEvents() { return events; },
    point,
    browse,
  };
  return api;
}
