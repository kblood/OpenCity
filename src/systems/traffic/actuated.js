// SIG-1: actuated signals for the real city. The generic controller is the traffic-signals kit; this file is the game's side of it: which
// stages a junction has (read off its connectors), how long each runs, and the detector readings built from the cars on its approaches.
import { projectArc } from './graph.js';
import { createSignalController } from '../../vendor/extensions/traffic-signals/index.js';

// Stage order of a four-way junction: the x street's through and rights, its protected lefts, then the z street's.
const ORDER = ['x', 'x:1', 'x:-1', 'z', 'z:1', 'z:-1'];

/**
 * Timings in seconds. `main` is an arterial through a junction that meets a smaller street (recall: it rests green and gives way when a
 * side street is detected); `side` is that smaller street; `even` is a junction where neither street outranks the other (the signal
 * rests on the last green); `left` is a protected left turn, on call.
 */
export const ACTUATED_TIMING = Object.freeze({
  main: Object.freeze({ min: 9, max: 22, gap: 2.6, clear: 1.3 }),
  side: Object.freeze({ min: 5, max: 11, gap: 2.2, clear: 1.3 }),
  even: Object.freeze({ min: 6, max: 14, gap: 2.4, clear: 1.3 }),
  left: Object.freeze({ min: 3.1, max: 6, gap: 1.4, clear: 1 }),
});
/** A vehicle this close to its stop line (metres) places a call; one within `extendRange` of it, and moving, extends the green. */
export const CALL_RANGE = 70;
const extendRange = speed => Math.min(60, Math.max(32, speed * 3.6));

/** The signal plan of a junction with these movement groups, whose through street runs along `major` ('x', 'z' or null). */
export function actuatedPlan(groups, major, timing = ACTUATED_TIMING, pedestrian = { walk: 5.5, clear: 1, lockout: 26 }) {
  const stages = [];
  for (const id of ORDER) {
    if (!groups.has(id)) continue;
    const left = id.includes(':');
    const axis = id[0];
    const through = left ? timing.left : major === null ? timing.even : axis === major ? timing.main : timing.side;
    stages.push({ id, green: id, ...through, recall: !left && major !== null && axis === major });
  }
  return { stages, rest: major === null ? 'last' : major, pedestrian };
}

/**
 * One controller per signalled junction, created when it is first needed. `network` is the traffic graph, `majorOf(intersection)` the axis
 * of its through street. Controllers only run near the observer; a junction nobody watched restarts at rest (the kit's catch-up limit).
 */
export function createActuatedSignals({ network, majorOf, timing = ACTUATED_TIMING, pedestrian, coordination = null, options }) {
  const info = new Map();
  for (const edge of network.byId.values()) {
    if (edge.kind !== 'lane') continue;
    for (const id of edge.next) {
      const connector = network.byId.get(id);
      if (connector?.kind !== 'connector') continue;
      let item = info.get(connector.intersection);
      if (!item) info.set(connector.intersection, item = { groups: new Set(), lanes: new Set(), readings: {} });
      item.groups.add(connector.group);
      item.lanes.add(edge);
    }
  }
  const controllers = new Map();
  const pedestrians = new Set();
  const signalled = [...network.intersections.values()].filter(item => item.mode === 'signal' && info.has(item.id));

  function controllerOf(intersection) {
    let controller = controllers.get(intersection.id);
    if (!controller) {
      const plan = actuatedPlan(info.get(intersection.id).groups, majorOf(intersection), timing, pedestrian);
      if (coordination) {
        const wave = coordination(intersection, plan);
        if (wave) plan.coordination = wave;
      }
      controller = createSignalController(plan, options);
      controllers.set(intersection.id, controller);
    }
    return controller;
  }

  // Detector readings from the cars on the approach lanes: a car heading for a stage's movement within CALL_RANGE calls it, and one in the
  // stage's extension zone (the dilemma zone included) holds its green. A car stopped far from the line (a queue tail) does not extend.
  function sense(item, laneCars, player) {
    const out = item.readings;
    for (const key in out) out[key] = null;
    for (const lane of item.lanes) {
      const list = laneCars.get(lane.id);
      if (!list) continue;
      for (const car of list) {
        if (car.stationary || car.role === 'roadblock') continue;
        const turn = network.byId.get(car.route[1]) ?? network.byId.get(lane.next[0]);
        const toEnd = lane.length - car.s;
        if (toEnd > CALL_RANGE || toEnd < -1) continue;
        const group = turn?.group;
        if (!group) continue;
        const reading = out[group] ??= { call: true, extend: false };
        if (!reading.extend && toEnd < extendRange(car.speed) && (car.speed > 1 || toEnd < 14)) reading.extend = true;
      }
    }
    if (player) senseDriver(item, player, out);
    return out;
  }

  // The car the player drives is not an ambient car, so the detector reads it from its pose: it calls and extends the stage of the lane it
  // is on, by the straight connector (or the right-turn or first one when the lane has none), the same way an ambient car heading on does.
  function senseDriver(item, player, out) {
    let best = null;
    for (const lane of item.lanes) {
      const at = projectArc(lane, player), toEnd = lane.length - at.s;
      if (at.distance > 2.8 || toEnd > CALL_RANGE || toEnd < -1 || (best && at.distance >= best.distance)) continue;
      if (player.speed > 1.5 && player.heading && player.heading.x * Math.sin(at.yaw) + player.heading.z * Math.cos(at.yaw) < 0.5) continue;
      best = { lane, toEnd, distance: at.distance };
    }
    if (!best) return;
    const turns = best.lane.next.map(id => network.byId.get(id)).filter(edge => edge?.kind === 'connector');
    const group = (turns.find(edge => edge.turn === 'straight') ?? turns.find(edge => edge.turn === 'right') ?? turns[0])?.group;
    if (!group) return;
    const reading = out[group] ??= { call: true, extend: false };
    if (!reading.extend && best.toEnd < extendRange(player.speed) && (player.speed > 1 || best.toEnd < 14)) reading.extend = true;
  }

  return {
    controllers,
    signalled,
    info,
    controllerOf,
    /** Run the junctions within `range` of `observer` up to `now`. */
    update(now, observer, range, laneCars, player = null) {
      for (const intersection of signalled) {
        const id = intersection.id;
        // beyond the range only a junction a car is waiting at runs: a bus laid out past it (the transit layer keeps them out to 260 m) must
        // still call its stage, or it holds at a red the controller never leaves; an empty far junction costs nothing and is caught up when asked
        if ((Math.abs(intersection.x - observer.x) > range || Math.abs(intersection.z - observer.z) > range) && ![...info.get(id).lanes].some(lane => laneCars.get(lane.id)?.length)) continue;
        controllerOf(intersection).advance(now, sense(info.get(id), laneCars, player), pedestrians.delete(id));
      }
    },
    phase(intersection, now) {
      const controller = controllerOf(intersection);
      if (!controller.tick || controller.tick * controller.step < now - 0.45) controller.advance(now);
      return controller.phase();
    },
    sinceGreen(intersection, group, now) { return controllerOf(intersection).sinceGreen(group, now); },
    callPedestrian(id) { pedestrians.add(id); },
    snapshot() {
      return { v: 1, controllers: Object.fromEntries([...controllers].map(([id, controller]) => [id, controller.snapshot()])), pedestrians: [...pedestrians].sort() };
    },
    restore(saved) {
      controllers.clear();
      pedestrians.clear();
      for (const id of saved.pedestrians ?? []) pedestrians.add(id);
      for (const [id, state] of Object.entries(saved.controllers ?? {})) {
        const intersection = network.intersections.get(id);
        if (intersection && info.has(id)) controllerOf(intersection).restore(state);
      }
    },
  };
}

/**
 * A green wave along the arterials: the arterial's stage keeps the green during the first `split` of every `cycle`, and side-street
 * stages start only in the rest of it (the kit's coordination). Each junction's clock is staggered by the time a platoon at `speed` m/s
 * needs to reach it along the street, so a platoon released by one junction finds the next green. Pass it as `signals.coordination`.
 */
export const greenWave = ({ cycle = 52, split = 0.62, speed = 15 } = {}) => (intersection, plan) => {
  const major = plan.rest;
  if (major === 'last') return null;
  return { cycle, yield: Math.round(cycle * split), offset: ((-intersection[major] / speed) % cycle + cycle) % cycle, stage: major };
};
