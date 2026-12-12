import { SIMULATION_TIERS, simulationBand } from '../scheduler/index.js';
import { createTrafficGraph, projectArc, sampleArc } from './graph.js';
import { DEFAULT_TRAFFIC_PROFILE, PROXY_RANGE, canSpawnTraffic, idmAcceleration, mobilLaneChange, pursuitSteering, trafficPhysicsTier,
  trafficSpan as span } from './model.js';
import { gapAccepted, realPlan, signalOffset, signalPhase } from './signals.js';
import { interceptControls } from './intercept.js';
import { createActuatedSignals } from './actuated.js';

export * from './graph.js';
export * from './model.js';
export * from './signals.js';
export * from './carjack.js';
export * from './intercept.js';
export { ACTUATED_TIMING, actuatedPlan, greenWave } from './actuated.js';

// draw / outer (L1): traffic lives and is drawn out to the car impostor distance (vehicles/parking.js CAR_LOD), inside the
// physics tiles (game/physics.js TILE_RADIUS).
export const TRAFFIC_QUALITY = Object.freeze({
  HIGH: { cars: 26, bodies: 5, inner: 28, outer: 130, draw: 128, hz: [20, 12, 4], change: true },
  MEDIUM: { cars: 18, bodies: 3, inner: 26, outer: 108, draw: 106, hz: [15, 9, 3], change: true },
  LOW: { cars: 10, bodies: 2, inner: 22, outer: 80, draw: 78, hz: [10, 6, 2], change: false },
  MINIMAL: { cars: 6, bodies: 0, inner: 19, outer: 56, draw: 54, hz: [7, 4, 2], change: false },
});

const LONG_LANE = 110;
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
// Distance from the stop line to a waiting car's centre.
const stopMargin = car => car.length * 0.5 + 0.55;
const BAND_INDEX = { near: 0, visible: 1, far: 2 };
const ordinary = item => item.kind === 'traffic';
const PARK = { gear: 1, throttle: 0, brake: 1, steer: 0, handbrake: true };

export function createTrafficSystem({ graph, scheduler, parallelSpacing, laneOffsets, random = Math.random,
  emit = () => {}, adapter = {}, onRoute, telemetry, dispatch: dispatchWindows, groupedJunctions = false, classWeights,
  signalControl = 'actuated', signals: signalOptions, unsignalledGroups = signalControl === 'actuated' }) {
  // R7-7b: the dispatch windows (metres from the target) were tuned for 48 m blocks. A real city passes its own; the legacy numbers stay the default.
  const window = { min: 32, max: 96, ideal: 41, roadblock: 51, response: { near: 22, nearGoal: 14, far: 72 }, ...dispatchWindows,
    response: { near: 22, nearGoal: 14, far: 72, ...dispatchWindows?.response } };
  const network = createTrafficGraph(graph, { parallelSpacing, laneOffsets });
  const intersections = new Map(graph.nodes.map(node => [node.id, node.intersection]));
  const corridors = new Map(network.lanes.map(lane =>
    [lane.id, [intersections.get(lane.from), intersections.get(lane.to)].sort().join('/')]));
  const cars = new Map(), laneCars = new Map(), crossing = new Map(), waits = new Map();
  // R7-7a: a real-scale junction is 30 m across and passes a green group of cars together (straights and rights of both directions
  // do not cross); `crossers` lists every car inside a junction so a signal admits cars of its own group instead of one at a time.
  const crossers = new Map();
  const throughput = new Map();
  let quality = 'MEDIUM', sequence = 0, now = 0, spawnAt = 0, bootstrapped = false;
  let pullOutAt = 65;
  let spawned = 0, despawned = 0, entries = 0, completed = 0, recoveries = 0, changes = 0;
  let observer = { x: 0, z: 0 };
  // R7-7a-2: where the observer is heading (smoothed from its own movement), so a real-profile spawn can leave the road ahead of a moving
  // player free of fresh cars that would only form a queue in front of them.
  let heading = null, watchedAt = null;
  // SIG-1: after the player takes a car, the road ahead of it stays free of fresh spawns for a while (see clearAhead).
  let keepClear = null;
  const nearby = [];

  function updatePose(car) {
    car.pose = sampleArc(network.byId.get(car.edge), car.s);
    const lateral = car.lateral + (car.avoid ?? 0) + (car.laybyNow ?? 0);
    if (lateral) {
      car.pose.x -= Math.cos(car.pose.yaw) * lateral;
      car.pose.z += Math.sin(car.pose.yaw) * lateral;
    }
    if (car.yawOffset) car.pose.yaw += car.yawOffset;
  }

  function index(car) {
    const { x, z } = car.pose;
    scheduler.spatial.set(car.id, x, z, car);
  }

  function create(lane, s, { role = 'civilian', speed, goal = null, route, id, modelId, paint, lateral = 0,
    yawOffset = 0, closeLane = false } = {}) {
    if (!id) {
      do { id = `traffic-${++sequence}`; } while (adapter.idAvailable?.(id) === false || cars.has(id));
    }
    if (cars.has(id) || network.isClosed(lane.id)) return null;
    const car = {
      id, kind: 'traffic', role, edge: lane.id, district: lane.district, s, speed: speed ?? lane.speedLimit * (0.28 + random() * 0.25),
      pace: 0.82 + random() * 0.22, paint: paint ?? random(), passenger: role === 'civilian' && random() < 0.23,
      physics: null, route: route ?? [lane.id], goal, pathVersion: network.version,
      last: now, due: now, waited: null, gate: null, stuck: null, heldUntil: 0,
      lateral, yawOffset, closeLane, changeAt: 0, honkAt: 0, escapeUntil: 0,
    };
    if (modelId) car.modelId = modelId;
    const profile = { ...DEFAULT_TRAFFIC_PROFILE, ...adapter.profile?.(car) };
    Object.assign(car, { length: profile.length, idm: profile.idm, wheelbase: profile.wheelbase, maxSteer: profile.maxSteer,
      lookahead: profile.lookahead, politeness: profile.politeness, pace: car.pace * profile.paceScale });
    updatePose(car);
    index(car);
    cars.set(id, car);
    if (role === 'roadblock') {
      Object.assign(car, { speed: 0, stationary: true, obstacle: true });
      if (closeLane) network.setClosed(car.edge);
    }
    else if (!route) requestRoute(car, goal);
    spawned++;
    emit('traffic:spawned', car);
    return car;
  }

  function remove(car, reason) {
    scheduler.paths.cancel(car.id);
    scheduler.spatial.remove(car.id);
    cars.delete(car.id);
    if (car.closeLane) network.setClosed(car.edge, false);
    if (car.physics) adapter.detach?.(car, reason);
    if (car.proxy) adapter.proxy?.(car, false);
    despawned++;
    emit('traffic:despawned', { id: car.id, reason });
  }

  function destination(car) {
    const edge = network.byId.get(car.edge);
    if (car.escapeUntil > now) {
      return network.lanes.reduce((best, lane) => dist(observer, lane.b) > dist(observer, best.b) ? lane : best).id;
    }
    const next = edge.next.map(id => network.byId.get(id)).filter(item =>
      !network.isClosed(item.id) && (item.kind === 'lane' || !network.isClosed(item.next[0])));
    if (next.length && random() < 0.58) {
      const index = Math.floor(random() ** 1.4 * next.length);
      const target = next.sort((a, b) => (a.turn !== 'straight') - (b.turn !== 'straight'))[index];
      return target.kind === 'lane' ? target.id : target.next[0];
    }
    return network.lanes[Math.floor(random() * network.lanes.length)]?.id;
  }

  function requestRoute(car, target = null) {
    const from = car.edge;
    const to = target !== from ? target || destination(car) : destination(car);
    if (!to || to === from) return;
    const version = network.version;
    scheduler.paths.request(car.id, () => network.route(from, to), path => {
      if (!cars.has(car.id) || car.edge !== from || version !== network.version) return;
      if (path?.length > 1) {
        car.route = path;
        onRoute?.(car.id, from, to);
      }
      car.pathVersion = version;
    }, car.role === 'police' || car.response ? 3 : 1);
  }

  function nextEdge(car) {
    const id = car.route[1];
    if (id && !network.isClosed(id)) return network.byId.get(id);
    return null;
  }

  /** The signal plan of an intersection: legacy's one plan, or on the real profile the plan that favours the arterial through it. */
  function planOf(intersection) {
    if (!groupedJunctions) return undefined;
    if (intersection.plan === undefined) {
      const axes = new Set(intersection.incoming.map(id => network.byId.get(id)).filter(edge => edge?.class === 'arterial').map(edge => edge.axis));
      intersection.plan = realPlan(axes.size === 1 ? [...axes][0] : null);
    }
    return intersection.plan;
  }

  // SIG-1: on the real profile a junction's signal is run by an actuated controller (the traffic-signals kit): detectors on the approaches,
  // minimum and maximum green, gap-out, recall on the arterial, a pedestrian interval on demand. `signalControl: 'fixed'` keeps the
  // R7-7a time plans (the A/B baseline); the legacy city never leaves them.
  const majorOf = intersection => {
    if (intersection.major === undefined) {
      const axes = new Set(intersection.incoming.map(id => network.byId.get(id)).filter(edge => edge?.class === 'arterial').map(edge => edge.axis));
      intersection.major = axes.size === 1 ? [...axes][0] : null;
    }
    return intersection.major;
  };
  const actuated = groupedJunctions && signalControl === 'actuated' ?
    createActuatedSignals({ network, majorOf, timing: signalOptions?.timing, pedestrian: signalOptions?.pedestrian, coordination: signalOptions?.coordination,
      options: signalOptions?.controller }) : null;

  /** The signal of a signalled junction now: { green, pedestrian, remaining }. */
  function signalNow(intersection) {
    if (actuated) return actuated.phase(intersection, now);
    const plan = planOf(intersection);
    return signalPhase(now, signalOffset(intersection, plan), plan);
  }

  const crossCache = new Map();
  function pathsCross(a, b) {
    const key = `${a.id}|${b.id}`;
    let hit = crossCache.get(key);
    if (hit === undefined) {
      hit = a.segments.some(p => b.segments.some(q => {
        const d = (p.b.x - p.a.x) * (q.b.z - q.a.z) - (p.b.z - p.a.z) * (q.b.x - q.a.x);
        if (Math.abs(d) < 1e-9) return false;
        const t = ((q.a.x - p.a.x) * (q.b.z - q.a.z) - (q.a.z - p.a.z) * (q.b.x - q.a.x)) / d;
        const u = ((q.a.x - p.a.x) * (p.b.z - p.a.z) - (q.a.z - p.a.z) * (p.b.x - p.a.x)) / d;
        return t >= 0 && t <= 1 && u >= 0 && u <= 1;
      }));
      crossCache.set(key, hit);
    }
    return hit;
  }

  function addCrosser(id, car) {
    const list = crossers.get(id);
    if (!list) crossers.set(id, [car]); else if (!list.includes(car)) list.push(car);
  }

  function dropCrosser(id, car) {
    const list = crossers.get(id);
    const at = list ? list.indexOf(car) : -1;
    if (at >= 0) list.splice(at, 1);
  }

  /** Is another car in the junction in a way that stops `car` entering by `next`? One car at a time, except a grouped signal. */
  function junctionBusy(intersection, car, next) {
    if (groupedJunctions && intersection.mode === 'signal') {
      return Boolean(crossers.get(intersection.id)?.some(other => {
        if (other === car) return false;
        const edge = network.byId.get(other.edge);
        if (edge.outgoing === next.outgoing) return true;
        // a car left over from the previous phase (a left turn takes 5 s across 30 m) only holds back those whose paths cross its own
        return edge.group !== next.group && pathsCross(edge, next);
      }));
    }
    // SIG-1: a real-scale stop or yield junction is 30 m across; letting one car through at a time held every other approach for the whole
    // crossing (4 to 5 s a car). Cars whose paths do not meet may be inside together; the turn order (waits, gapAccepted) is unchanged.
    if (groupedJunctions && unsignalledGroups) {
      return Boolean(crossers.get(intersection.id)?.some(other => {
        if (other === car) return false;
        const edge = network.byId.get(other.edge);
        return edge.outgoing === next.outgoing || pathsCross(edge, next);
      }));
    }
    return crossing.has(intersection.id) && crossing.get(intersection.id) !== car;
  }

  function rebuildLanes() {
    laneCars.clear();
    crossing.clear();
    crossers.clear();
    waits.clear();
    for (const car of cars.values()) {
      const edge = network.byId.get(car.edge);
      // R7-7a-2: a bus laid over in its layby has left the travel lane: nothing queues behind it and it blocks no one
      if (Math.abs(car.laybyNow ?? 0) > 1.8 && edge.kind === 'lane') continue;
      if (!laneCars.has(car.edge)) laneCars.set(car.edge, []);
      laneCars.get(car.edge).push(car);
      if (edge.kind === 'connector') { crossing.set(edge.intersection, car); addCrosser(edge.intersection, car); }
    }
    for (const list of laneCars.values()) list.sort((a, b) => a.s - b.s);
    // SIG-1: the car a stop or yield junction waits for is the first at the line of its own lane. A car queued behind another, which had stamped its
    // wait first, was named the first waiting and could not move, so the head of its lane was never allowed to go: an all-way stop jammed for minutes
    // in a queue-filled downtown (the fixed-time baseline as well).
    for (const list of laneCars.values()) {
      const car = list[list.length - 1];
      if (car.waited === null || !car.gate) continue;
      const first = waits.get(car.gate);
      if (!first || car.waited < first.waited || (car.waited === first.waited && car.id < first.id)) waits.set(car.gate, car);
    }
  }

  function neighbors(edge, s, self) {
    let leader, follower;
    for (const car of laneCars.get(edge) ?? []) {
      if (car === self || car.edge !== edge) continue;
      if (car.s >= s && (!leader || car.s < leader.s)) leader = car;
      if (car.s <= s && (!follower || car.s > follower.s)) follower = car;
    }
    return { leader, follower };
  }

  function clearance(car, lane, s) {
    const { leader } = neighbors(lane.id, s, car);
    if (leader) return { gap: leader.s - s - span(car, leader), speed: leader.speed };
    return { gap: Infinity, speed: car.speed };
  }

  const reckless = car => Boolean(car.criminal?.reckless || car.pursuit?.reckless);

  function roadAhead(car, edge, next) {
    const remaining = edge.length - car.s;
    if (!next) return false;
    if (edge.kind !== 'lane' || next.kind === 'lane') return true;
    const intersection = network.intersections.get(next.intersection);
    if (remaining > 21) return true;
    if (junctionBusy(intersection, car, next)) return false;
    const outgoing = next.next[0];
    const first = laneCars.get(outgoing)?.[0];
    if (network.isClosed(outgoing) || (first ? first.s - span(car, first) : Infinity) < 2.5) return false;
    if (adapter.crossing?.(intersection.id)) return false;
    if (intersection.mode === 'signal') {
      const phase = signalNow(intersection);
      // A car that committed on green but then stopped at the line (its exit was blocked) waits for the next green: it would
      // otherwise creep in on red once the exit cleared (P1 red-light check on HIGH).
      if (phase.green === next.group) car.greenAt = now;
      // R7-2: the exemption lasts only as long as the green it was committed on (the clearance interval), not for as long as the
      // car keeps moving: `committed` was re-armed every tick the exemption held, so a car creeping forward after the player (or a
      // blocked exit) released it ran in on red.
      return phase.green === next.group || (car.committed === next.id && car.speed > 1 && now - (car.greenAt ?? -Infinity) < 0.9) || reckless(car);
    }
    // Fleeing suspects and police in pursuit do not wait their turn at a stop sign either.
    if (reckless(car)) return true;
    if (car.waited === null || car.gate !== intersection.id) {
      car.waited = now;
      car.gate = intersection.id;
    }
    const firstWaiting = waits.get(intersection.id);
    let approaching = Infinity;
    if (next.turn === 'left' && now - car.waited < 4) {
      for (const candidate of cars.values()) {
        if (candidate === car || candidate.speed < 0.8) continue;
        const entry = network.byId.get(candidate.edge);
        if (entry.kind === 'lane' && network.byId.get(candidate.route[1])?.intersection === intersection.id) {
          approaching = Math.min(approaching, (entry.length - candidate.s) / candidate.speed);
        }
      }
    }
    // R7-7a: a car that has been waved on keeps its turn until it is through. Without the latch it crept off the line, its
    // `stoppedAt` cleared above 0.48 m/s, the stop rule (stopped for 0.85 s) failed again and it braked: 25 s for the last 3 m.
    if (groupedJunctions && car.granted === intersection.id) return true;
    const accepted = gapAccepted({ turn: next.turn, occupied: false, first: !firstWaiting || firstWaiting === car,
      stop: intersection.mode === 'stop', stoppedFor: car.stoppedAt == null ? 0 : now - car.stoppedAt, approaching });
    if (accepted && groupedJunctions) car.granted = intersection.id;
    return accepted;
  }

  function advance(car, edge, next) {
    if (!next) return;
    car.s = Math.max(0, car.s - edge.length);
    car.edge = next.id;
    if (telemetry && car.role === 'civilian' && car.route.length === 2) {
      emit('traffic:trip', { id: car.id, role: car.role, goal: next.id, position: car.pose });
    }
    car.route.shift();
    car.waited = null;
    car.stoppedAt = null;
    car.committed = null;
    car.granted = null;
    car.gate = null;
    if (next.kind === 'connector') {
      entries++;
      crossing.set(next.intersection, car);
      addCrosser(next.intersection, car);
    }
    if (edge.kind === 'connector') {
      completed++;
      throughput.set(edge.intersection, (throughput.get(edge.intersection) ?? 0) + 1);
      if (crossing.get(edge.intersection) === car) crossing.delete(edge.intersection);
      dropCrosser(edge.intersection, car);
    }
  }

  function laneChange(car, edge, pole, playerBlocked, yieldToPolice) {
    if (!TRAFFIC_QUALITY[quality].change || now < car.changeAt || edge.kind !== 'lane' ||
        edge.length - car.s < 13 || car.role === 'roadblock') return;
    for (const id of edge.neighbors) {
      if (network.isClosed(id)) continue;
      const lane = network.byId.get(id);
      const { follower } = neighbors(id, car.s, car);
      const { leader, follower: oldFollower } = neighbors(edge.id, car.s, car);
      const candidate = clearance(car, lane, car.s);
      const before = idmAcceleration(car.speed, pole, leader ? leader.s - car.s - span(car, leader) : Infinity, leader?.speed, car.idm);
      const after = idmAcceleration(car.speed, pole, candidate.gap, candidate.speed, car.idm);
      if (candidate.gap < 2.2 || (follower && car.s - follower.s < span(car, follower) + 2.3)) continue;
      const followerTarget = follower ? lane.speedLimit * follower.pace : 0;
      const oldTarget = oldFollower ? edge.speedLimit * oldFollower.pace : 0;
      const signedBias = yieldToPolice ? (lane.index > edge.index ? 1.5 : -1.5) : 0;
      if (!mobilLaneChange({ before, after, bias: signedBias + (playerBlocked ? 2 : 0), politeness: car.politeness,
        newFollowerAfter: follower ? idmAcceleration(follower.speed, followerTarget, car.s - follower.s - span(car, follower), car.speed,
          follower.idm) : 0,
        newFollowerBefore: follower ? idmAcceleration(follower.speed, followerTarget,
          candidate.gap + car.s - follower.s, candidate.speed, follower.idm) : 0,
        oldFollowerBefore: oldFollower ? idmAcceleration(oldFollower.speed, oldTarget, car.s - oldFollower.s - span(car, oldFollower),
          car.speed, oldFollower.idm) : 0,
        oldFollowerAfter: oldFollower ? idmAcceleration(oldFollower.speed, oldTarget,
          leader ? leader.s - oldFollower.s - span(oldFollower, leader) : Infinity, leader?.speed, oldFollower.idm) : 0 })) continue;
      const beforePose = sampleArc(edge, car.s), afterPose = sampleArc(lane, car.s);
      car.lateral = (afterPose.x - beforePose.x) * Math.cos(afterPose.yaw) -
        (afterPose.z - beforePose.z) * Math.sin(afterPose.yaw);
      const destination = car.route.at(-1);
      car.edge = lane.id;
      const equivalent = lane.next.map(key => network.byId.get(key)).find(turn => turn.outgoing === car.route[2]);
      car.route = equivalent ? [lane.id, equivalent.id, ...car.route.slice(2)] : [lane.id];
      car.changeAt = now + 4;
      scheduler.paths.cancel(car.id);
      if (!equivalent) requestRoute(car, car.goal ?? destination);
      changes++;
      return lane;
    }
  }

  function currentPhysics(car, edge, next) {
    const reading = adapter.read?.(car);
    if (!reading) return edge;
    car.pose = reading;
    car.speed = Math.max(0, reading.speed);
    const projection = projectArc(edge, reading);
    car.s = projection.s;
    if (next && projection.s >= edge.length - 1.15 && projectArc(next, reading).s > 0.10) {
      advance(car, edge, next);
      car.s = projectArc(next, reading).s;
      return next;
    }
    return edge;
  }

  function steer(car, edge, next, acceleration, cap, permitted) {
    const length = Math.min(8 + car.lookahead - 2.5, car.lookahead + car.speed * 0.55);
    const approach = car.s + length;
    let target = sampleArc(edge, approach);
    if (next && permitted && approach > edge.length) target = sampleArc(next, approach - edge.length);
    if (car.avoid) {
      target.x -= Math.cos(target.yaw) * car.avoid;
      target.z += Math.sin(target.yaw) * car.avoid;
    }
    const rate = Math.abs(wrapAngle(target.yaw - car.pose.yaw));
    const lateralBrake = rate > 0.7 && car.speed > 3.2;
    const desired = Math.max(0, Math.min(cap, car.speed + acceleration * 0.48));
    const error = desired - car.speed;
    const stopped = desired < 0.45 && car.speed < 0.46;
    adapter.control?.(car, {
      gear: 1, throttle: lateralBrake || stopped ? 0 : Math.min(1, Math.max(0, error * 0.42 + 0.08)),
      brake: stopped ? 1 : Math.min(1, Math.max(lateralBrake ? 0.32 : 0, -error * 0.41)),
      steer: pursuitSteering(car.pose, target, car.wheelbase, car.maxSteer), handbrake: stopped,
    });
  }

  function drive(car, dt) {
    if (car.stationary) return;
    let edge = network.byId.get(car.edge);
    let next = nextEdge(car);
    if (car.physics) {
      edge = currentPhysics(car, edge, next);
      next = nextEdge(car);
      if (adapter.held?.(car)) {
        if (telemetry) car.telemetryMotion = 'held';
        index(car);
        return;
      }
      if (car.abandoning) {
        adapter.control?.(car, PARK);
        if (adapter.stopped?.(car) ?? Math.abs(car.speed) <= 0.5) remove(car, 'abandon');
        else index(car);
        return;
      }
      if (adapter.recover?.(car, now)) {
        if (telemetry) car.telemetryMotion = 'recovering';
        adapter.control?.(car, PARK);
        index(car);
        return;
      }
      // A police unit carrying out a physical stop is steered to a goal instead of along its lane (see intercept.js).
      const goal = car.intercept?.(car);
      if (goal) {
        if (telemetry) car.telemetryMotion = 'intercept';
        adapter.control?.(car, interceptControls(car, goal));
        index(car);
        return;
      }
    }
    if (car.pathVersion !== network.version && car.route.slice(1).some(network.isClosed)) {
      car.route.length = 1;
      scheduler.paths.cancel(car.id);
    }
    if (car.pathVersion !== network.version) car.pathVersion = network.version;
    if (!next || car.goal && car.route.at(-1) !== car.goal) requestRoute(car, car.goal);
    next = nextEdge(car);
    nearby.length = 0;
    scheduler.spatial.query(car.pose.x, car.pose.z, 29, item => item !== car, nearby);
    const forward = Math.sin(car.pose.yaw), along = Math.cos(car.pose.yaw);
    let obstacle = Infinity, siren = false, avoid = 0;
    let playerBlocked = false;
    for (const other of nearby) {
      if ((other.role === 'police' && !other.stationary || other.response?.siren) && car.role === 'civilian') siren = true;
      if (!other.obstacle && other.kind !== 'pedestrian') continue;
      const at = other.kind === 'pedestrian' ? other.agent.position : other.pose;
      if (Math.abs((at.y ?? 0) - (car.pose.y ?? 0)) > 2.6) continue;
      const dx = at.x - car.pose.x, dz = at.z - car.pose.z;
      const front = dx * forward + dz * along;
      const signedSide = dx * along - dz * forward;
      const side = Math.abs(signedSide);
      if (front < 0 || front >= 19 || side > (other.kind === 'pedestrian' ? 1.15 : 2.05)) continue;
      const gap = Math.max(0, front - (other.kind === 'pedestrian' || other.kind === 'player' ? car.length / 2 + 0.325 : span(car, other)));
      obstacle = Math.min(obstacle, gap);
      if (other.kind === 'player' && gap < 12) {
        playerBlocked = true;
        if (TRAFFIC_QUALITY[quality].change && edge.kind === 'lane' && edge.length - car.s > 10) {
          avoid = signedSide >= 0 ? 0.72 : -0.72;
        }
      }
    }
    car.avoid = (car.avoid ?? 0) + (avoid - (car.avoid ?? 0)) * Math.min(1, dt * 5);
    if (playerBlocked && now >= car.honkAt) {
      car.honkAt = now + 3 + random() * 2;
      emit('traffic:honk', car);
    }
    const pace = car.pursuit?.pace ?? (car.role === 'police' ? 1.12 : car.criminal?.pace ?? (car.escapeUntil > now ? 1.14 : car.pace));
    let target = edge.speedLimit * pace * (siren ? 0.53 : 1);
    const changed = car.response?.edge === edge.id ? null : laneChange(car, edge, target, playerBlocked, siren);
    if (changed) {
      edge = changed;
      next = nextEdge(car);
    }
    if (car.speed < 0.48 && edge.length - car.s < stopMargin(car) + 3) car.stoppedAt ??= now;
    else car.stoppedAt = null;
    const permit = roadAhead(car, edge, next);
    const ahead = clearance(car, edge, car.s);
    if (car.role === 'civilian' && quality !== 'MINIMAL' && permit && edge.kind === 'lane' &&
        edge.length - car.s > 14 && car.speed < 3 && ahead.speed < 1.4 && ahead.gap < 7) {
      car.queuedSince ??= now;
      if (now - car.queuedSince > 4 && now >= car.honkAt) {
        car.honkAt = now + 24;
        emit('traffic:honk', car);
      }
    } else {
      car.queuedSince = null;
    }
    const gap = ahead.gap <= obstacle ? ahead : { gap: obstacle, speed: 0 };
    if (next && permit) {
      const limit = next.speedLimit * pace;
      if (edge.length - car.s < 13) target = Math.min(target, Math.sqrt(limit * limit + 2 * 1.1 * (edge.length - car.s)));
      if (edge.kind === 'lane' && edge.length - car.s < stopMargin(car) + 1.8) car.committed = next.id;
      const beyond = laneCars.get(next.id)?.[0];
      if (beyond && edge.length - car.s + beyond.s - span(car, beyond) < gap.gap) {
        gap.gap = edge.length - car.s + beyond.s - span(car, beyond);
        gap.speed = beyond.speed;
      }
    }
    const stop = edge.length - car.s - stopMargin(car);
    if (!permit && stop < gap.gap) {
      gap.gap = stop;
      gap.speed = 0;
    }
    // A halted car (boxed in by police, or held for an ambient crime) brakes to a stop in place.
    if (car.response?.edge === edge.id) {
      const gapToScene = Math.max(.5, car.response.s - car.s + car.idm.minGap);
      if (gapToScene < gap.gap) {
        gap.gap = gapToScene;
        gap.speed = 0;
      }
    }
    // T1 transit: a bus (or any car given a stopAt) halts at a point on its lane, for a stop, and holds there until the game clears it.
    if (car.stopAt?.edge === edge.id) {
      const gapToStop = Math.max(.3, car.stopAt.s - car.s + 0.4);
      if (gapToStop < gap.gap) {
        gap.gap = gapToStop;
        gap.speed = 0;
      }
      car.stopAt.reached = car.speed < 0.35 && car.stopAt.s - car.s < 2.4;
    }
    if (car.haltUntil > now) {
      gap.gap = Math.min(gap.gap, Math.max(0.5, car.speed * car.speed / 9));
      gap.speed = 0;
    }
    const acceleration = idmAcceleration(car.speed, target, gap.gap, gap.speed, car.idm);
    const cap = Math.sqrt(Math.max(0, 2 * (car.idm.braking + 0.4) * (gap.gap - 0.65) + gap.speed ** 2));
    if (telemetry) {
      // A physical car can settle slightly farther back than the kinematic IDM minimum.
      const queueSlack = car.physics ? 0.6 : 0.25;
      const queued = gap.speed < 0.8 && gap.gap <= car.idm.minGap + queueSlack;
      car.telemetryMotion = !next ? 'routing' :
        !permit && stop < 3 ? 'wait-gate' : queued || cap < 2 ? 'wait-queue' : 'moving';
      car.telemetryTraffic = { edge: edge.id, gap: Number.isFinite(gap.gap) ? gap.gap : null,
        leaderSpeed: gap.speed, permitted: permit, stop };
    }
    if (car.physics) {
      steer(car, edge, next, acceleration, Math.min(target, cap), permit);
    } else {
      const speed = Math.max(0, Math.min(target, cap, car.speed + acceleration * dt));
      car.braking = speed < car.speed - 0.18 * dt || speed < 0.4 && target < 0.4;
      car.speed = speed;
      car.s += Math.max(0, Math.min(car.speed * dt, gap.gap - 0.3));
      if (permit && car.s >= edge.length) advance(car, edge, next);
      car.lateral *= Math.exp(-3.2 * dt);
      if (car.layby !== undefined || car.laybyNow) {
        car.laybyNow = (car.laybyNow ?? 0) + ((car.layby ?? 0) - (car.laybyNow ?? 0)) * Math.min(1, dt * 1.6);
        if (Math.abs(car.laybyNow) < 0.02 && !car.layby) car.laybyNow = 0;
      }
      updatePose(car);
    }
    index(car);

    // Red-light queues are normal. Only recover a route or a chassis that has
    // remained stuck despite an open path, or a vehicle blocking an intersection.
    const jammed = car.role !== 'bus' && car.speed < 0.35 && (edge.kind === 'connector' || permit && gap.gap < 6 || !next);
    if (!jammed) car.stuck = null;
    else {
      car.stuck ??= now;
      if (now - car.stuck > 13 && !car.criminal && now >= car.heldUntil &&
          (edge.kind === 'connector' || !adapter.visible?.(car.pose))) {
        recoveries++;
        remove(car, 'gridlock');
      }
    }
  }

  // R7-7a-2: a real-profile spawn is skipped on a lane that already has a queue (a stopped car within 90 m downstream of the spawn
  // point), and on a lane running the player's way within 160 m ahead of a moving player: either would only add to the line a player
  // meets at the next signal.
  function spawnBlocked(lane, s, pose, distance) {
    // A car dropped within 28 m of a signal moves at 3 to 7 m/s with a physics body that cannot stop in time (the first cars after a
    // teleport ran the red there: P1 soak, 3 entries in 6 s), so a lane that ends at a signal takes new cars only further back.
    if (lane.length - s < 28) {
      const next = network.byId.get(lane.next?.[0]);
      if (next && network.intersections.get(next.intersection)?.mode === 'signal') return true;
    }
    for (const car of laneCars.get(lane.id) ?? []) {
      if (car.s > s && car.s - s < 90 && car.speed < 1.5) return true;
    }
    if (keepClear && now < keepClear.until && distance < 170) {
      const ahead = sampleArc(lane, Math.min(lane.length, s + 4));
      const dx = ahead.x - pose.x, dz = ahead.z - pose.z, run = Math.hypot(dx, dz) || 1;
      const toX = pose.x - keepClear.x, toZ = pose.z - keepClear.z, along = toX * keepClear.fx + toZ * keepClear.fz;
      if ((dx * keepClear.fx + dz * keepClear.fz) / run > 0.6 && along > -6 && Math.abs(toX * keepClear.fz - toZ * keepClear.fx) < 30) return true;
    }
    if (heading && distance < 160) {
      const ahead = sampleArc(lane, Math.min(lane.length, s + 4));
      const dx = ahead.x - pose.x, dz = ahead.z - pose.z, run = Math.hypot(dx, dz) || 1;
      const toX = pose.x - observer.x, toZ = pose.z - observer.z;
      if ((dx * heading.x + dz * heading.z) / run > 0.6 && (toX * heading.x + toZ * heading.z) / (distance || 1) > 0.7) return true;
    }
    return false;
  }

  function populate(config, density = 1) {
    const cap = Math.max(1, Math.round(config.cars * density));
    const civilians = [...cars.values()].filter(car => car.role === 'civilian');
    civilians.sort((a, b) => dist(b.pose, observer) - dist(a.pose, observer));
    let live = civilians.length;
    for (const car of civilians) {
      const distance = dist(car.pose, observer);
      if (car.abandoning || adapter.held?.(car) || now < car.heldUntil) continue;
      if (distance > config.outer + 30 || (live > cap && (!adapter.visible?.(car.pose) || distance > config.draw))) {
        remove(car, 'density');
        live--;
      }
    }
    if (live >= cap) return;
    if (config.change && adapter.pullOut && now >= pullOutAt) {
      const pulledOut = adapter.pullOut(observer);
      pullOutAt = now + (pulledOut ? 80 : 8);
      if (pulledOut) return;
    }
    const options = [];
    const counts = new Map();
    for (const car of civilians) {
      if (!cars.has(car.id) || dist(car.pose, observer) > config.draw) continue;
      const lane = network.byId.get(car.edge);
      if (lane.kind !== 'lane') continue;
      const key = corridors.get(lane.id);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const lane of network.lanes) {
      if (network.isClosed(lane.id)) continue;
      let s = lane.length * (0.25 + 0.5 * random());
      // R7-2: a long real-profile link (arterial blocks run 160 m and more) would put its one random sample outside the spawn ring
      // nearly every time, so the tier's cars never appear. Aim the sample at the ring. No legacy lane is this long (<= 98 m), so
      // the legacy random stream is untouched.
      if (lane.length > LONG_LANE) {
        const along = projectArc(lane, observer).s, reach = (config.inner + config.outer) / 2 * (0.7 + 0.6 * random());
        s = Math.min(lane.length, Math.max(0, along + (random() < 0.5 ? -reach : reach)));
      }
      const pose = sampleArc(lane, s);
      const distance = dist(pose, observer);
      if (distance < config.inner || distance > config.outer) continue;
      if (groupedJunctions && spawnBlocked(lane, s, pose, distance)) continue;
      if (adapter.loaded?.(pose) === false) continue;
      const visible = Boolean(adapter.visible?.(pose));
      const neighbors = scheduler.spatial.query(pose.x, pose.z, 9, item => ordinary(item) || item.obstacle);
      const gap = neighbors.reduce((min, item) => Math.min(min, dist(pose, item.pose)), Infinity);
      if (!canSpawnTraffic({ distance, visible, gap, bootstrap: !bootstrapped, inner: config.inner, outer: config.outer })) continue;
      // R7-7a: `classWeights` ({ arterial: 1, collector: 0.6, local: 0.3 }) is the share of spawns a road class draws; a lane of a lighter
      // class starts further down the queue of options, so busy streets fill first without any street staying empty.
      const classPenalty = classWeights ? (1 - (classWeights[lane.class] ?? 1)) * 1.2 : 0;
      options.push({ lane, s, pose, key: corridors.get(lane.id),
        order: random() * 0.22 + distance / config.draw + (distance > config.draw ? 1 : 0) + classPenalty });
    }

    const add = Math.min(cap - live, bootstrapped ? 3 : cap);
    let added = 0;
    while (added < add && options.length) {
      let best = 0, score = Infinity;
      for (let i = 0; i < options.length; i++) {
        const option = options[i];
        const weight = option.order + (counts.get(option.key) ?? 0) * 0.64;
        if (weight < score) { best = i; score = weight; }
      }
      const [{ lane, s, pose, key }] = options.splice(best, 1);
      if (scheduler.spatial.query(pose.x, pose.z, 8, item => ordinary(item) || item.obstacle).length) continue;
      if (create(lane, s)) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
        added++;
      }
    }
  }

  function bodies(config) {
    if (!adapter.attach) return;
    // Cars in a pursuit (the suspect and its units) get a body before the rest, so a stop can be physical.
    const sorted = [...cars.values()].sort((a, b) => Boolean(b.priority) - Boolean(a.priority) || dist(a.pose, observer) - dist(b.pose, observer));
    let attached = sorted.filter(car => car.physics).length;
    for (const car of sorted) {
      if (!car.physics) continue;
      const held = car.abandoning || now < car.heldUntil || adapter.held?.(car);
      const target = trafficPhysicsTier(dist(car.pose, observer), car.physics, quality, held);
      if ((!held && (!target || attached > config.bodies && dist(car.pose, observer) > 25 && !car.priority) ||
          adapter.loaded?.(car.pose) === false) && adapter.detach(car, 'lod') !== false) {
        car.physics = null;
        attached--;
      } else if (target && target !== car.physics && adapter.attach(car, target) !== false) {
        car.physics = target;
      }
    }
    for (const car of sorted) {
      if (attached >= config.bodies && !car.priority) break;
      if (car.physics || car.stationary || adapter.loaded?.(car.pose) === false) continue;
      const target = trafficPhysicsTier(dist(car.pose, observer), null, quality);
      if (target && adapter.attach(car, target) !== false) {
        car.physics = target;
        attached++;
      }
    }
  }

  // A car without a body of its own is still a solid object near the player: the host gives it a cheap proxy collider that follows
  // its rail pose (quality tiers cap the full bodies at 0 to 5, far fewer than the cars a player can drive into).
  function proxies() {
    if (!adapter.proxy) return;
    for (const car of cars.values()) {
      const want = !car.physics && dist(car.pose, observer) < (car.proxy ? PROXY_RANGE + 14 : PROXY_RANGE) &&
        adapter.loaded?.(car.pose) !== false;
      if (want !== Boolean(car.proxy)) car.proxy = adapter.proxy(car, want) !== false && want;
    }
  }

  const unregister = scheduler.register('traffic', {
    rate: context => context.active ? TRAFFIC_QUALITY[quality].hz[0] : 0,
    update(dt, time, context) {
      now = time;
      if (groupedJunctions && watchedAt !== null && time > watchedAt) {
        const dx = context.observer.x - observer.x, dz = context.observer.z - observer.z, step = Math.hypot(dx, dz), rate = step / (time - watchedAt);
        if (rate > 3 && rate < 60) {
          const mix = heading ? 0.25 : 1, hx = (heading?.x ?? 0) * (1 - mix) + dx / step * mix, hz = (heading?.z ?? 0) * (1 - mix) + dz / step * mix, norm = Math.hypot(hx, hz) || 1;
          heading = { x: hx / norm, z: hz / norm };
        } else if (rate < 1) heading = null;
      }
      watchedAt = time;
      observer = context.observer;
      const config = TRAFFIC_QUALITY[quality];
      if (context.ambient !== false && now >= spawnAt) {
        populate(config, context.density);
        bootstrapped = true;
        spawnAt = now + 0.75;
      }
      bodies(config);
      proxies();
      rebuildLanes();
      let driver = null;
      if (actuated) {
        const player = scheduler.spatial.query(observer.x, observer.z, 8, item => item.kind === 'player-car')[0];
        if (player) driver = { x: player.pose.x, z: player.pose.z, speed: player.speed ?? 0, heading };
      }
      actuated?.update(now, observer, config.outer + 60, laneCars, driver);
      for (const car of cars.values()) {
        if (car.due > now + 1e-8) continue;
        const band = simulationBand(dist(car.pose, observer), adapter.visible?.(car.pose) ?? true, [58, config.draw]);
        const hz = config.hz[BAND_INDEX[band]];
        const elapsed = dt ? Math.min(0.55, Math.max(0, now - car.last)) : 0;
        car.last = now;
        car.due = now + 1 / hz - 0.002;
        drive(car, elapsed);
      }
    },
  });

  return {
    network,
    get physical() { for (const car of cars.values()) if (car.physics) return true; return false; },
    setQuality(tier) { quality = tier; spawnAt = 0; scheduler.invalidate('traffic'); },
    get cars() { return cars.values(); },
    get: id => cars.get(id),
    spawn(laneId, s, options) {
      const lane = network.byId.get(laneId);
      return lane?.kind === 'lane' ? create(lane, Math.min(lane.length, Math.max(0, s)), options) : null;
    },
    dispatch(position, target, role = 'police', { avoid, modelId } = {}) {
      const goal = target && this.nearestLane(target);
      const origin = window.station?.(position);
      const candidates = network.lanes.filter(lane => {
        const at = sampleArc(lane, lane.length * 0.52);
        const distance = dist(at, position);
        const reach = origin && dist(at, origin) < 45 && distance < window.max * 2.4;     // a lane at the nearest station is always a candidate
        return distance > window.min && (distance < window.max || reach) && (!target || dist(lane.b, target) <= distance + 10) &&
          !network.isClosed(lane.id) && adapter.loaded?.(at) !== false &&
          !scheduler.spatial.query(at.x, at.z, 8, ordinary).length && !avoid?.(at);
      }).map(lane => {
        const at = sampleArc(lane, lane.length * 0.52);
        const radial = dist(at, position);
        if (role === 'roadblock') return { lane, score: Math.abs(radial - window.roadblock) +
          (target ? dist(at, target) * 0.65 + Math.abs((at.y ?? 0) - (target.y ?? 0)) * 4 : 0) };
        const direct = goal && lane.next.some(id => network.byId.get(id).outgoing === goal.id);
        const fromStation = origin && dist(at, origin) < 45 ? 30 : 0;
        return { lane, score: Math.abs(radial - window.ideal) + (target ? dist(lane.b, target) * 0.28 : 0) - (direct ? 18 : 0) - fromStation };
      }).sort((a, b) => a.score - b.score);
      const lane = candidates[0]?.lane;
      if (!lane) return null;
      return create(lane, lane.length * 0.52, { role, goal: goal?.id, modelId, closeLane: role === 'roadblock' });
    },
    dispatchResponse(point, role) {
      const goals = network.lanes.flatMap(edge => {
        if (network.isClosed(edge.id)) return [];
        const { s, distance } = projectArc(edge, point);
        if (distance > 16) return [];
        const match = sampleArc(edge, s);
        if (point.y !== undefined && Math.abs((match.y ?? 0) - point.y) > 2.7) return [];
        const stop = Math.max(3, Math.min(edge.length - 4, s - 5));
        return [{ edge, stop, distance: dist(sampleArc(edge, stop), point) }];
      }).sort((a, b) => a.distance - b.distance).slice(0, 4);
      const goalEdges = new Set(goals.map(({ edge }) => edge.id));
      const starts = network.lanes.flatMap(edge => {
        if (network.isClosed(edge.id)) return [];
        const s = 3;
        const at = sampleArc(edge, s);
        const distance = dist(at, point);
        // A clear approach on the scene's own street can avoid the queue
        // coming through a junction, especially when police are arriving too.
        return distance >= (goalEdges.has(edge.id) ? window.response.nearGoal : window.response.near) && distance <= window.response.far && adapter.loaded?.(at) !== false &&
          !scheduler.spatial.query(at.x, at.z, 7, item => item.kind === 'traffic' || item.obstacle).length ?
          [{ edge, at, s, distance, visible: adapter.visible?.(at) }] : [];
      }).sort((a, b) => a.distance - b.distance).slice(0, 14);
      const options = goals.flatMap(goal => starts.flatMap(start => {
        if (start.edge === goal.edge && start.s + 9 > goal.stop) return [];
        const penalty = goal.distance * 2.5 + (start.visible ? 10 : 0);
        return [{ start, goal, penalty, lower: dist(start.at, sampleArc(goal.edge, goal.stop)) + penalty }];
      })).sort((a, b) => a.lower - b.lower);
      let choice;
      for (const { start, goal, penalty, lower } of options) {
        if (choice && lower >= choice.score) break;
        const route = network.route(start.edge.id, goal.edge.id);
        if (!route) continue;
        const metres = route.reduce((sum, id) => sum + network.byId.get(id).length, goal.stop - goal.edge.length - start.s);
        const score = metres + penalty;
        if (!choice || score < choice.score) choice = { start, goal, route, score };
      }
      if (!choice) return null;
      const { start, goal, route } = choice;
      const car = create(start.edge, start.s, { role, goal: goal.edge.id, route: [...route], speed: 6 });
      if (!car) return null;
      car.response = { edge: goal.edge.id, s: goal.stop, siren: true };
      car.heldUntil = Infinity;
      car.pursuit = { pace: 1.24, reckless: true };
      return car;
    },
    releaseResponse(id) {
      const car = cars.get(id);
      if (!car?.response) return;
      car.response = null;
      car.pursuit = null;
      car.goal = null;
      car.haltUntil = 0;
      car.heldUntil = now + 5;
      scheduler.paths.cancel(id);
      requestRoute(car);
    },
    nearestLane(point) {
      let best, score = Infinity;
      for (const lane of network.lanes) {
        if (network.isClosed(lane.id)) continue;
        const next = projectArc(lane, point).distance;
        if (next >= score) continue;
        score = next;
        best = lane;
      }
      return best;
    },
    /**
     * The lane car `id` drives to for `point`: of the lanes nearly as near as the nearest one (within `slack` metres: both sides of
     * a street, its parallel lanes), the one its route reaches soonest. By distance alone a real unit coming south past the street the
     * player stood on was sent to that street's eastbound lane, 3.4 m nearer than the westbound one it could turn into, and drove
     * round the block (430 m) instead of passing the player. Without the car (or a route to any) it is nearestLane.
     */
    approachLane(id, point, slack = 8) {
      const car = cars.get(id);
      const near = [];
      let nearest = Infinity;
      for (const lane of network.lanes) {
        if (network.isClosed(lane.id)) continue;
        const { s, distance } = projectArc(lane, point);
        if (distance > nearest + slack) continue;
        nearest = Math.min(nearest, distance);
        near.push({ lane, s, distance });
      }
      const metres = ({ lane, s }) => {
        if (!car) return 0;
        if (lane.id === car.edge) return s >= car.s ? s - car.s : Infinity;
        const route = network.route(car.edge, lane.id);
        if (!route) return Infinity;
        return route.slice(0, -1).reduce((sum, edge) => sum + network.byId.get(edge).length, s - car.s);
      };
      let best = null;
      for (const option of near) {
        if (option.distance > nearest + slack) continue;
        const score = metres(option) + option.distance * 2;
        if (!best || score < best.score || best.score === Infinity && option.distance < best.distance) best = { ...option, score };
      }
      return best?.lane ?? null;
    },
    /** T1: halt a car at s on its lane edge (stopAt = { edge, s }); null releases it. */
    stopAt(id, stop) {
      const car = cars.get(id);
      if (!car) return false;
      car.stopAt = stop ? { edge: stop.edge, s: stop.s, reached: false } : null;
      return true;
    },
    retarget(id, lane) {
      const car = cars.get(id);
      if (car && car.goal !== lane) {
        scheduler.paths.cancel(id);
        car.goal = lane;
        requestRoute(car, lane);
      }
    },
    react(id, reaction, seconds = 12) {
      const car = cars.get(id);
      if (!car || car.role !== 'civilian') return false;
      if (reaction === 'abandon') remove(car, 'abandon');
      else {
        car.escapeUntil = now + seconds;
        scheduler.paths.cancel(car.id);
        requestRoute(car);
      }
      return true;
    },
    /**
     * R7-7a-2: the player has just taken a car. An ambient car standing still within `radius` metres in front of it (a queue, or a car
     * held at a red) would block the first seconds of the drive, so those leave; a moving car, a bus, or one a pursuit holds stays.
     */
    clearAhead(position, yaw, radius = 15) {
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      // SIG-1: a queue longer than `radius` held the new driver anyway (a LOW suburb cell sat 45 s behind one), so the clearing follows the
      // queue: a stopped car within `chain` metres of the one before it, out to `reach`, goes too. Cars with a body leave the same way
      // (detached by remove); a held, parked or pursuit car stays.
      const chain = 14, reach = 110;
      const stopped = [];
      for (const car of cars.values()) {
        if (car.role !== 'civilian' || car.speed > 1.2 || car.stationary || car.priority || now < car.heldUntil || car.abandoning) continue;
        const dx = car.pose.x - position.x, dz = car.pose.z - position.z, along = dx * fx + dz * fz;
        if (along > -3 && along < reach && Math.abs(dx * fz - dz * fx) < 6) stopped.push({ car, along });
      }
      stopped.sort((a, b) => a.along - b.along);
      let cleared = 0, edge = radius;
      for (const item of stopped) {
        if (item.along > edge) break;
        remove(item.car, 'cleared');
        cleared++;
        edge = Math.max(edge, item.along + chain);
      }
      keepClear = { x: position.x, z: position.z, fx, fz, until: now + 25 };
      return cleared;
    },
    /** R7-7a-2: move a halted car sideways by `offset` metres (positive: the way a lane change's `lateral` runs) out of its lane, 0 returns it. */
    layby(id, offset = 0) {
      const car = cars.get(id);
      if (!car) return false;
      car.layby = offset;
      return true;
    },
    stopDamaged(id) {
      const car = cars.get(id);
      if (!car || car.abandoning) return false;
      if (!car.physics || car.stationary) remove(car, 'abandon');
      else {
        car.abandoning = true;
        scheduler.paths.cancel(id);
        adapter.control?.(car, PARK);
      }
      return true;
    },
    // Ambient crime hooks: stop a car in place, or mark it as a fleeing criminal (faster, runs signals, never culled).
    halt(id, seconds) {
      const car = cars.get(id);
      if (!car) return false;
      car.haltUntil = seconds > 0 ? now + seconds : 0;
      if (seconds > 0) car.heldUntil = Math.max(car.heldUntil, car.haltUntil);
      return true;
    },
    setCriminal(id, options) {
      const car = cars.get(id);
      if (!car || car.role !== 'civilian') return false;
      car.criminal = options ? { pace: 1.2, reckless: true, ...options } : null;
      car.heldUntil = options ? Infinity : now + 2;
      return true;
    },
    // Physical stops: `intercept(car)` returns a goal { x, z, speed } the car is steered to (or null to drive its lane), and a
    // `priority` car gets a physics body ahead of ordinary traffic and keeps it while it is near enough.
    setIntercept(id, fn) {
      const car = cars.get(id);
      if (!car) return false;
      car.intercept = fn || null;
      return true;
    },
    setPriority(id, on) {
      const car = cars.get(id);
      if (!car) return false;
      car.priority = Boolean(on);
      return true;
    },
    // A police unit in pursuit: faster and it runs signals (lights and siren). `null` stands it back down.
    setPursuit(id, options) {
      const car = cars.get(id);
      if (!car) return false;
      car.pursuit = options ? { pace: 1.3, reckless: true, ...options } : null;
      return true;
    },
    // Where a car will be after `seconds` if it keeps to its route, so units can cut it off.
    predict(id, seconds) {
      const car = cars.get(id);
      if (!car) return null;
      let edge = network.byId.get(car.edge), s = car.s, meters = Math.max(car.speed, 6) * seconds, index = 0;
      while (meters > edge.length - s) {
        const next = network.byId.get(car.route[index + 1]);
        if (!next) { meters = edge.length - s; break; }
        meters -= edge.length - s;
        edge = next;
        s = 0;
        index++;
      }
      const { x, z } = sampleArc(edge, s + meters);
      return { x, z };
    },
    collision(id, until) { const car = cars.get(id); if (car) car.heldUntil = Math.max(car.heldUntil, until); },
    makeStationary(id) {
      const car = cars.get(id);
      if (!car) return;
      if (car.physics && adapter.detach(car, 'park') !== false) car.physics = null;
      scheduler.paths.cancel(id);
      Object.assign(car, { stationary: true, obstacle: true, speed: 0 });
    },
    suspend() {
      for (const car of cars.values()) if (car.physics) {
        adapter.control?.(car, PARK);
      }
    },
    remove(id, reason = 'removed') {
      const car = cars.get(id);
      if (!car) return false;
      remove(car, reason);
      return true;
    },
    planOf,
    phase(intersectionId) {
      const intersection = network.intersections.get(intersectionId);
      return intersection?.mode === 'signal' ? signalNow(intersection) : null;
    },
    /** Seconds since `group` last had green at a signalled junction (0 while it has it); null when that is out of the kept history. */
    sinceGreen(intersectionId, group) {
      const intersection = network.intersections.get(intersectionId);
      if (intersection?.mode !== 'signal') return null;
      if (actuated) { signalNow(intersection); return actuated.sinceGreen(intersection, group, now); }
      const plan = planOf(intersection), offset = signalOffset(intersection, plan);
      for (let back = 0; back <= 60; back += 0.1) if (signalPhase(now - back, offset, plan).green === group) return +back.toFixed(1);
      return null;
    },
    /** A pedestrian is waiting at this junction's crossing: an actuated signal serves it with a pedestrian interval. */
    callPedestrian(intersectionId) { actuated?.callPedestrian(intersectionId); },
    get actuated() { return Boolean(actuated); },
    /** The signal controllers' state as plain JSON (null for fixed-time signals), and its restore: save / load. */
    signalState() { return actuated?.snapshot() ?? null; },
    restoreSignals(saved) { if (actuated && saved) actuated.restore(saved); },
    stats() {
      return { active: cars.size, physical: [...cars.values()].filter(car => car.physics).length,
        spawned, despawned, entries, completed, recoveries, laneChanges: changes, routing: network.stats(),
        throughput: Object.fromEntries(throughput) };
    },
    dispose() {
      unregister();
      for (const car of cars.values()) remove(car, 'dispose');
    },
  };
}

export default function trafficExtension(options) {
  let system;
  return { id: 'traffic', quality: SIMULATION_TIERS,
    init(ctx) { system = createTrafficSystem({ ...options, emit: ctx.emit }); system.setQuality(ctx.quality); return system; },
    setQuality(tier) { system.setQuality(tier); },
    dispose() { system?.dispose(); } };
}
