// Buses as traffic cars: the part of the adapter that needs no renderer, so it runs headless in tests.
// A bus near the player is a real traffic car (role 'bus': the same IDM, lane changes and signals as every car) that is told where
// to halt (traffic.stopAt) and which lane to head for; the core is told where the car actually is (core.report).
import { locate } from './roads.js';

const STUCK = 60; // seconds a bus may sit still between stops (a red light, a queue) before it is given up on
const LAYBY = 3.2; // metres a laid-over bus sits out of its lane
const PROXY = { chassisSizeM: [2.55, 3.1, 12], chassisOffsetM: [0, 1.55, 0] }; // the 12 m city bus (vehicle-render/city-bus.js), ground to roof

export function createBusLayer({ traffic, maps }) {
  const network = traffic.network;
  const buses = new Map(); // run id -> { run, car, key, lastSpeed, braking }
  const reserved = new Set(); // runs the player drives: no traffic car for them
  const heroes = new Map(); // run id -> () => { x, y, z, yaw, speed }: the player's own vehicle
  let core = null;
  let stuck = 0; // buses given up on, for the debug panel and the tests

  /** Where a stop event sits on the lane graph: { edge, s }. */
  function placeOf(line, ev) {
    const map = maps.get(`${line.id}:${ev.leg}`);
    if (!map) return null;
    return map.places?.get(ev.id) ?? locate(map, ev.s, line.legs[ev.leg].closed ? 1 : 0);
  }

  function create(run, at, speed) {
    const car = traffic.spawn(at.edge, at.s, { role: 'bus', id: `bus:${run.id}`, modelId: 'city_bus', speed: Math.max(0, speed), goal: at.edge });
    if (!car) return false;
    car.proxyBox = PROXY;
    buses.set(run.id, { run, car, key: null, lastSpeed: 0, braking: false });
    return true;
  }

  const hooks = {
    attach(run) {
      const line = core.line(run.line);
      if (line.mode !== 'bus' || reserved.has(run.id)) return false;
      const at = placeOf(line, { leg: run.leg, s: run.s });
      if (!at || network.isClosed(at.edge)) return false;
      for (const other of traffic.cars) if (other.edge === at.edge && Math.abs(other.s - at.s) < 17) return false;
      return create(run, at, run.v);
    },
    detach(run) {
      traffic.remove(`bus:${run.id}`, 'transit');
      buses.delete(run.id);
    },
  };

  /** The car is told where to go next: the lane of the stop it works towards, and the exact place to halt. */
  function steer(bus) {
    const { run, car } = bus;
    const line = core.line(run.line);
    const ev = run.phase === 'move' ? line.profile.stops[run.next] : run.cur;
    if (!ev) return;
    const key = `${run.phase === 'move' ? 'go' : 'at'}${ev.global}:${run.cycle}`;
    if (key === bus.key) return;
    const at = placeOf(line, ev);
    if (!at) return;
    bus.key = key;
    traffic.stopAt(car.id, { edge: at.edge, s: at.s });
    traffic.retarget(car.id, at.edge);
  }

  /**
   * R7-7a-2: a bus laying over at a line terminal pulls out of the travel lane toward its stop (a layby of the kerb lane), so the bus
   * behind it and the traffic that follows are not held for the whole layover; it eases back into the lane when the run moves again.
   */
  function layby(bus) {
    const { run, car } = bus;
    let offset = 0;
    const line = core.line(run.line);
    const terminal = run.cur && line.legs[run.leg]?.stops.at(-1)?.id === run.cur.id;
    if ((run.phase === 'transfer' || run.phase === 'dwell' && terminal) && car.stopAt?.reached && !car.physics) {
      const pole = run.cur && core.stop(run.cur.id)?.at, yaw = car.pose.yaw;
      if (pole) {
        const side = (pole[0] - car.pose.x) * -Math.cos(yaw) + (pole[1] - car.pose.z) * Math.sin(yaw);
        offset = (side >= 0 ? 1 : -1) * LAYBY;
      }
    }
    traffic.layby(car.id, offset);
  }

  /** Once a frame: steer every bus and tell the core where its car is. */
  function sync() {
    for (const bus of buses.values()) {
      const { run } = bus;
      const car = traffic.get(bus.car.id);
      if (!car) { buses.delete(run.id); core.release(run); continue; }
      bus.car = car;
      steer(bus);
      layby(bus);
      const { pose } = car;
      core.report(run, { x: pose.x, z: pose.z, y: pose.y ?? 0, yaw: pose.yaw, pitch: pose.pitch ?? 0, v: car.speed, atStop: Boolean(car.stopAt?.reached) });
      bus.braking = car.speed < bus.lastSpeed - 0.05 && car.speed > 0.2;
      bus.lastSpeed = car.speed;
      // a bus wedged in a gridlock would hold its slot and the timetable for ever: hand its run back to the schedule (the car is removed)
      if (run.phase === 'move' && car.speed < 0.2) bus.stuckSince ??= core.time;
      else bus.stuckSince = null;
      if (bus.stuckSince !== null && core.time - bus.stuckSince > STUCK) {
        traffic.remove(car.id, 'transit');
        buses.delete(run.id);
        core.release(run);
        stuck++;
      }
    }
  }

  /** A run that jumped (fast travel): a new car at its new place. */
  function relocate(run) {
    const bus = buses.get(run.id);
    if (!bus) return;
    const line = core.line(run.line);
    traffic.remove(bus.car.id, 'transit');
    buses.delete(run.id);
    const at = placeOf(line, run.cur ?? line.profile.stops[run.next]);
    if (!at || !create(run, at, 0)) core.release(run);
  }

  /** Where a run's vehicle is: the AI bus's car or the player's vehicle. */
  function poseOf(run) {
    const bus = buses.get(run.id);
    if (bus) return { x: bus.car.pose.x, y: bus.car.pose.y ?? 0, z: bus.car.pose.z, yaw: bus.car.pose.yaw, speed: bus.car.speed };
    return heroes.get(run.id)?.() ?? null;
  }

  /**
   * A place on the street for a new bus at `at` ({ edge, s }), clear of the traffic there: the place itself when no car is
   * within a bus length (`gap`, centre to centre), else that far back along the edge, up to three times (a bus still dwelling
   * at the stop keeps it, the new one pulls up behind). The new bus's centre stays `start` metres into its edge, off the
   * junction behind it. null when the edge has no clear room.
   */
  function clearPlace(at, { gap = 13.5, start = 6 } = {}) {
    for (let back = 0; back <= 3 * gap; back += gap) {
      const s = at.s - back;
      if (s < start && back) return null;
      if (![...traffic.cars].some(other => other.edge === at.edge && Math.abs(other.s - s) < gap)) return back ? { ...at, s } : at;
    }
    return null;
  }

  /** The player takes this run: its traffic car (if any) goes away and none is made again. */
  function reserve(run, provider) {
    reserved.add(run.id);
    hooks.detach(run);
    if (provider) heroes.set(run.id, provider);
  }
  function release(run) { reserved.delete(run.id); heroes.delete(run.id); }

  return { buses, heroes, get stuck() { return stuck; }, hooks, poseOf, clearPlace, reserve, release, sync, relocate, placeOf, bind(next) { core = next; }, dispose() { for (const bus of buses.values()) traffic.remove(bus.car.id, 'transit'); buses.clear(); } };
}
