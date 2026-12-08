// Passenger NPCs at the stops the player can see: people wait where the core says people wait, walk to the door when a bus
// boards them and step off when it lets people out. The core owns the numbers (how many wait, board, alight); this file only
// gives a few of them a body, capped by the quality tier, and never more than the core says exist.
// People are the city's own scripted pedestrians (pedestrians.crime), so they are recycled ambient people, not extra agents.

const SHOW = 70; // metres from the player: stops further away have nobody drawn
const DROP = 95;
const WAIT_SPOTS = [-2.6, -1.8, -1.0, -0.2, 0.6, 1.4, 2.2, 3.0];

export function createPassengers({ core, layer, pedestrians, life, cap = 4 }) {
  const crime = pedestrians.crime;
  const waiting = new Map(); // stop id -> [{ id, spot, arrived }]
  const boarding = []; // { id, run, since }
  const leaving = []; // { id, until }
  let limit = cap, nextScan = 0;

  const alive = id => Boolean(crime.state(id)?.alive);
  const away = (id, at) => { const state = crime.state(id); return state ? Math.hypot(state.position.x - at.x, state.position.z - at.z) : Infinity; };
  const dropPerson = (id, mode = 'expire') => { crime.release(id, mode); };

  function spotFor(stop, index) {
    const [dx, dz] = stop.dir ?? [1, 0];
    const along = WAIT_SPOTS[index % WAIT_SPOTS.length];
    // the pavement runs to the right of the bus; stop.at is on it, a pace back from the kerb
    return { x: stop.at[0] + dx * along - dz * 0.2, z: stop.at[1] + dz * along + dx * 0.2 };
  }

  /** The front door of a bus, in world metres. */
  function doorOf(run) {
    const bus = layer.buses.get(run.id);
    if (!bus) return null;
    const { x, z, yaw } = bus.car.pose;
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    return { x: x + sin * 3.4 - cos * 1.9, z: z + cos * 3.4 + sin * 1.9 };
  }

  core.on('board', ({ run, stop, boarding: boarded, alighting }) => {
    if (!limit) return;
    const near = waiting.get(stop.id);
    if (near?.length && layer.buses.has(run.id)) {
      for (let i = 0; i < boarded && near.length; i++) boarding.push({ id: near.shift().id, run, since: life.time });
    }
    const door = doorOf(run);
    if (!door || !alighting || !waiting.has(stop.id)) return;
    const [dx, dz] = stop.dir ?? [1, 0];
    for (let i = 0; i < Math.min(alighting, limit); i++) {
      const id = crime.script([door.x, 0, door.z], life.time, { role: 'passenger', speed: 1.5 });
      if (!id) break;
      const away = 6 + i * 2.2 + Math.random() * 3;
      crime.walk(id, { x: stop.at[0] + dx * away, z: stop.at[1] + dz * away }, 1.5);
      leaving.push({ id, until: life.time + 16 });
    }
  });

  return {
    setCap(next) { limit = next; if (!limit) this.clear(); },
    get count() { let n = 0; for (const list of waiting.values()) n += list.length; return n + boarding.length + leaving.length; },
    /** Per frame. `at` is the player. */
    tick(at, now = life.time) {
      for (let i = boarding.length - 1; i >= 0; i--) {
        const item = boarding[i];
        const door = doorOf(item.run);
        const state = crime.state(item.id);
        if (!door || !state?.alive || now - item.since > 14 || Math.hypot(state.position.x - door.x, state.position.z - door.z) < 1.1) {
          dropPerson(item.id);
          boarding.splice(i, 1);
        } else crime.walk(item.id, door, 2.1);
      }
      for (let i = leaving.length - 1; i >= 0; i--) {
        const item = leaving[i];
        const state = crime.state(item.id);
        if (!state?.alive || now > item.until || state.arrived) {
          if (state?.alive) dropPerson(item.id, 'wander');
          leaving.splice(i, 1);
        }
      }
      if (now < nextScan) return;
      nextScan = now + 0.7;
      for (const stop of core.net.stops.values()) {
        const distance = Math.hypot(stop.at[0] - at.x, stop.at[1] - at.z);
        const list = waiting.get(stop.id);
        if (distance > DROP) {
          if (list) { for (const person of list) dropPerson(person.id); waiting.delete(stop.id); }
          continue;
        }
        if (distance > SHOW || !limit || stop.kind !== 'bus') continue;
        const want = Math.min(limit, core.queue(stop.id).count);
        const people = list ?? [];
        if (!list) waiting.set(stop.id, people);
        for (let i = people.length - 1; i >= 0; i--) if (!alive(people[i].id)) people.splice(i, 1);
        while (people.length < want) {
          const spot = spotFor(stop, people.length);
          const id = crime.script([spot.x, 0, spot.z], now, { role: 'passenger', speed: 1.3, reach: 0.45, goal: spot });
          if (!id) break;
          people.push({ id, spot, held: false });
        }
        for (const person of people) {
          if (person.held) continue;
          if (crime.state(person.id)?.arrived) { crime.hold(person.id, true, 'idle'); person.held = true; }
        }
        // the queue shrank (a bus took people we did not see leave): let the surplus go out of sight
        while (people.length > want && away(people[0].id, at) > 22) dropPerson(people.shift().id);
      }
    },
    clear() {
      for (const list of waiting.values()) for (const person of list) dropPerson(person.id);
      waiting.clear();
      for (const item of boarding) dropPerson(item.id);
      boarding.length = 0;
      for (const item of leaving) dropPerson(item.id, 'wander');
      leaving.length = 0;
    },
    dispose() { this.clear(); },
  };
}
