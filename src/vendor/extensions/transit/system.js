// The transit runtime: runs (one vehicle doing one cycle of a line) at four levels of detail, passenger queues, fares,
// signalling, disruption. Engine-free: the game feeds it observers and the hour, and renders what it reports.
//
//   schedule  analytic: position = timetable(time - departure - delay). Costs one binary search per run per frame.
//   sim       the core drives it (rail): bounded acceleration, stops at platforms, obeys block signals and closures.
//   external  the game drives it (a bus as a traffic car): the game calls report(); the core runs stops, dwell, boarding.
//   (a run with driver 'player' is external and the player controls it)
import { createRandom } from './random.js';
import { createQueues, alightingCount, dwellFor } from './queues.js';
import { headwayAt, periodAt, DEFAULT_PERIODS } from './service.js';
import { createFares } from './fares.js';
import { createFollower } from './motion.js';

const MARGIN = 6;

export function createTransit(net, options = {}) {
  const {
    hysteresis = 1.35, seed = 1, hooks = {}, fares: fareOptions, capacity,
    decay = 0.03, stopTolerance = 4.5,
  } = options;
  let near = options.near ?? 240, maxNear = options.maxNear ?? 14;
  const random = createRandom(seed);
  const queues = createQueues({ random, capacity });
  const fares = createFares(fareOptions);
  const periods = net.periods ?? DEFAULT_PERIODS;
  const listeners = new Map();
  const emit = (type, payload) => {
    for (const fn of listeners.get(type) ?? []) fn(payload);
    for (const fn of listeners.get('*') ?? []) fn(type, payload);
  };
  const states = new Map();
  for (const line of net.lines) {
    states.set(line.id, { line, runs: [], nextDep: null, suspendedUntil: -1, closures: [], follower: line.drive === 'internal' ? createFollower({ accel: line.vehicle.accel, brake: line.vehicle.brake }) : null });
  }
  const runs = [];
  const scratch = {};
  let time = 0, hour = 12, nextId = 1, primed = false, observers = [], nearCount = 0;
  let nextClosure = 1;
  const counters = { spawned: 0, retired: 0, promoted: 0, demoted: 0, boarded: 0, alighted: 0 };

  const stopOf = (id) => net.stops.get(id);
  const lineOf = (run) => states.get(run.line).line;
  const eventOf = (run, index = run.next) => lineOf(run).profile.stops[index];

  // ---- placement -------------------------------------------------------------------------------------------------------
  function pose(run, line) {
    const leg = line.legs[run.leg];
    leg.path.at(run.s, run.pose);
    return run.pose;
  }

  /** Elapsed timetable time that matches where a sim/external run actually is. */
  function equivalentElapsed(run, line) {
    const profile = line.profile;
    if (run.level === 'schedule') return time - run.dep - run.delay;
    if (run.phase === 'dwell') {
      const ev = profile.stops[run.next - 1];
      return ev.depart - Math.min(ev.dwell, Math.max(0, run.dwellLeft));
    }
    if (run.phase === 'transfer') {
      const seg = profile.segments.find(item => item.kind === 'transfer' && item.leg === run.leg);
      return seg.t1 - Math.min(seg.t1 - seg.t0, run.transferLeft);
    }
    return profile.timeAtS(run.leg, run.s) ?? 0;
  }

  /** Put a sim/external run where the timetable has it at elapsed time `e`. */
  function syncFromProfile(run, line, e) {
    const profile = line.profile;
    profile.at(e, scratch);
    run.leg = scratch.leg;
    run.s = scratch.s;
    run.v = scratch.v;
    run.a = 0;
    if (scratch.kind === 'dwell') {
      const ev = profile.stops[scratch.stop];
      run.phase = 'dwell';
      run.cur = ev;
      run.next = scratch.stop + 1;
      run.dwellLeft = Math.max(0, ev.depart - e);
    } else if (scratch.kind === 'transfer') {
      run.phase = 'transfer';
      run.next = scratch.stop;
      run.transferLeft = Math.max(0, scratch.segment.t1 - e);
    } else {
      run.phase = 'move';
      run.next = scratch.stop;
    }
    run.served = run.next;
  }

  function spawn(state, dep) {
    const { line } = state;
    const run = {
      id: `${line.id}#${nextId++}`, line: line.id, dep, delay: 0, cycle: 0, level: 'schedule', driver: 'ai',
      leg: 0, s: 0, v: 0, a: 0, next: 0, served: 0, phase: 'dwell', dwellLeft: 0, transferLeft: 0, hold: 0,
      load: 0, riders: new Set(), pose: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 }, pinned: false, rolled: false,
      distance: Infinity, data: {},
    };
    // the first stop is served when it is reached; a fresh run starts with an empty load
    state.runs.push(run);
    runs.push(run);
    counters.spawned++;
    place(run, state);
    emit('spawn', { run });
    return run;
  }

  function prime() {
    primed = true;
    for (const state of states.values()) {
      const headway = headwayAt(state.line.service, hour, periods);
      if (!headway) { state.nextDep = time + 30; continue; }
      const duration = state.line.profile.duration;
      for (let k = Math.floor(duration / headway); k >= 1; k--) {
        const run = spawn(state, time - k * headway);
        // a run in the middle of its cycle already carries a plausible load
        run.load = Math.round(state.line.vehicle.capacity * 0.25 * random());
      }
      state.nextDep = time;
    }
  }

  // ---- disruption and signalling ---------------------------------------------------------------------------------------
  /** Furthest centre position this run may reach on its leg, from closures and (rail) the vehicles ahead. */
  function authority(run, state) {
    const { line } = state;
    const half = line.vehicle.length / 2;
    let limit = Infinity;
    for (const c of state.closures) {
      if (c.leg !== run.leg || (c.until !== undefined && c.until < time)) continue;
      if (c.s >= run.s - half) limit = Math.min(limit, c.s - half - MARGIN);
    }
    const leg = line.legs[run.leg];
    if (leg.blocks) {
      const ahead = [];
      for (const other of state.runs) {
        if (other === run || other.leg !== run.leg || other.s <= run.s) continue;
        ahead.push({ tail: other.s - line.vehicle.length / 2 });
      }
      for (const c of state.closures) if (c.leg === run.leg && (c.until === undefined || c.until >= time) && c.s >= run.s - half) ahead.push({ tail: c.s });
      limit = Math.min(limit, leg.blocks.limit(ahead, run.s, { half, gap: MARGIN }));
    }
    return limit;
  }

  // ---- boarding --------------------------------------------------------------------------------------------------------
  function serve(run, ev) {
    const line = lineOf(run);
    const stop = stopOf(ev.id);
    const q = queues.get(stop, time, hour);
    const legStops = line.legs[ev.leg].stops;
    const remaining = legStops.length - 1 - ev.index;
    const alighting = ev.role === 'end' ? Math.max(0, run.load - run.riders.size) : Math.min(Math.max(0, run.load - run.riders.size), alightingCount(Math.max(0, run.load - run.riders.size), remaining, random));
    let boarding = 0;
    if (ev.role !== 'end') boarding = queues.take(q, Math.max(0, line.vehicle.capacity - (run.load - alighting)));
    run.load += boarding - alighting;
    counters.boarded += boarding;
    counters.alighted += alighting;
    if (boarding || alighting) emit('board', { run, stop, boarding, alighting, queue: q.count });
    return { boarding, alighting, queue: q.count };
  }

  function arrive(run, ev) {
    const line = lineOf(run);
    const served = serve(run, ev);
    let dwell = dwellFor({ nominal: ev.dwell, boarding: served.boarding, alighting: served.alighting, doors: line.vehicle.doors ?? (line.mode === 'bus' ? 2 : 6) });
    if (ev.role === 'end' && line.drive === 'external') dwell += line.vehicle.layover ?? 0;
    run.phase = 'dwell';
    run.dwellLeft = dwell;
    run.cur = ev;
    run.next = ev.global + 1;
    run.served = run.next;
    run.arrivedAt = time;
    emit('arrive', { run, stop: stopOf(ev.id), event: ev, ...served, dwell });
  }

  /** The end of a stop's dwell: go on, change leg, or finish the cycle. */
  function departOrAdvance(run, state) {
    const line = state.line;
    const ev = run.cur ?? eventOf(run, run.next - 1);
    run.hold = 0;
    if (run.next >= line.profile.stops.length) { finishCycle(run, state); return; }
    const nextEvent = line.profile.stops[run.next];
    if (nextEvent.leg !== ev.leg) {
      if (line.drive === 'internal') {
        run.phase = 'transfer';
        run.transferLeft = line.vehicle.layover ?? 25;
        emit('depart', { run, stop: stopOf(ev.id), event: ev });
        return;
      }
      run.leg = nextEvent.leg;
      // the game's vehicle is where it is: find it on the new leg's path
      if (run.level === 'external' && run.pose) run.s = line.legs[run.leg].path.project(run.pose.x, run.pose.z).s;
      emit('leg', { run, leg: run.leg });
    }
    run.phase = 'move';
    emit('depart', { run, stop: stopOf(ev.id), event: ev });
  }

  function finishCycle(run, state) {
    const keep = run.riders.size > 0 || run.pinned || near_(run);
    if (keep) {
      // someone is watching or riding: carry on into the next cycle instead of vanishing
      run.cycle++;
      run.dep += state.line.profile.duration + run.delay;
      run.delay = 0;
      run.rolled = true;
      if (run.level === 'schedule') place(run, state); else restart(run, state);
      emit('cycle', { run });
      return false;
    }
    retire(run, state);
    return true;
  }

  function restart(run, state) {
    run.leg = 0;
    run.next = 1;
    run.served = 1;
    run.phase = 'dwell';
    run.cur = state.line.profile.stops[0];
    run.dwellLeft = run.cur.dwell;
    if (run.level === 'sim') { run.s = state.line.legs[0].stops[0].s; run.v = 0; }
    else if (run.level === 'external') { // a loop's cycle closes at its length: the new cycle starts at the first stop again, not a lap further
      const path = state.line.legs[0].path;
      if (path.closed && run.s >= path.length - 1) run.s -= path.length;
    }
    emit('leg', { run, leg: 0 });
  }

  function retire(run, state) {
    if (run.level === 'external') hooks.detach?.(run);
    state.runs.splice(state.runs.indexOf(run), 1);
    runs.splice(runs.indexOf(run), 1);
    run.retired = true;
    counters.retired++;
    emit('retire', { run });
  }

  const near_ = (run) => observers.length && run.distance < near * 1.6;

  // ---- level changes ---------------------------------------------------------------------------------------------------
  function place(run, state) {
    const e = time - run.dep - run.delay;
    state.line.profile.at(e, scratch);
    run.leg = scratch.leg;
    run.s = scratch.s;
    run.v = scratch.v;
    pose(run, state.line);
  }

  function promote(run, state) {
    const line = state.line;
    const e = time - run.dep - run.delay;
    if (line.drive === 'internal') {
      run.level = 'sim';
      syncFromProfile(run, line, Math.min(e, line.profile.duration - 1e-3));
    } else {
      syncFromProfile(run, line, Math.min(e, line.profile.duration - 1e-3));
      run.level = 'external';
      if (!hooks.attach?.(run)) {
        run.level = 'schedule';
        run.refused = time;
        return false;
      }
    }
    nearCount++;
    run.lagDt = 0;
    counters.promoted++;
    emit('level', { run, level: run.level });
    return true;
  }

  function demote(run, state, silent = false) {
    if (run.level === 'external' && !silent) hooks.detach?.(run);
    const eq = equivalentElapsed(run, state.line);
    run.delay = (time - run.dep) - eq;
    run.level = 'schedule';
    run.phase = run.phase === 'transfer' ? 'dwell' : run.phase;
    nearCount = Math.max(0, nearCount - 1);
    counters.demoted++;
    emit('level', { run, level: 'schedule' });
  }

  /**
   * Near slots go to the runs closest to an observer: candidates are taken nearest first, and when the budget is full a candidate
   * that is clearly nearer than the farthest evictable near run takes its slot (that run drops back to the timetable).
   */
  const EVICT_MARGIN = 40;
  function promoteNearest(list) {
    let candidates = null;
    for (const run of list) {
      if (run.retired || run.level !== 'schedule' || !(run.distance < near) || run.refused > time - 4) continue;
      (candidates ??= []).push(run);
    }
    if (!candidates) return;
    candidates.sort((a, b) => a.distance - b.distance);
    for (const run of candidates) {
      if (nearCount >= maxNear) {
        let victim = null;
        for (const other of list) {
          if (other.retired || other.level === 'schedule' || other.pinned || other.riders.size > 0 || other.driver === 'player') continue;
          if (other.distance > run.distance + EVICT_MARGIN && other.distance > near * 0.5 && (!victim || other.distance > victim.distance)) victim = other;
        }
        if (!victim) break; // candidates are sorted: nothing farther down the list can do better
        demote(victim, states.get(victim.line));
      }
      promote(run, states.get(run.line));
    }
  }

  // ---- per-level stepping ----------------------------------------------------------------------------------------------
  const LAZY_RADIUS = 2, LAZY_FRAMES = 4;
  let lazySeed = 0;
  /** True when this far schedule run skips the frame (its dt is banked and spent on the frame it is stepped). */
  function lazy(run, dt) {
    run.lag ??= lazySeed++ % LAZY_FRAMES; // staggered, so the work is spread evenly over the frames
    if (++run.lag < LAZY_FRAMES) { run.lagDt = (run.lagDt ?? 0) + dt; return true; }
    run.lag = 0;
    return false;
  }

  function stepSchedule(run, state, dt) {
    const { line } = state;
    const profile = line.profile;
    let e = time - run.dep - run.delay;
    if (e >= profile.duration) { finishCycle(run, state); return; }
    profile.at(e, scratch);
    const limit = authority(run, state);
    if (limit < scratch.s) {
      const t = profile.timeAtS(scratch.leg, Math.max(0, limit));
      if (t !== null && t < e) { run.delay += e - t; e = t; profile.at(e, scratch); }
    }
    // aggregate boarding for stops the timetable has reached
    while (run.served < profile.stops.length && profile.stops[run.served].arrive <= e) {
      const ev = profile.stops[run.served];
      serve(run, ev);
      run.served++;
    }
    run.next = run.served;
    run.leg = scratch.leg;
    run.s = scratch.s;
    run.v = scratch.v;
    run.phase = scratch.kind;
    if (run.delay !== 0) run.delay -= Math.sign(run.delay) * Math.min(Math.abs(run.delay), decay * dt);
    pose(run, line);
  }

  function stepSim(run, state, dt) {
    const { line, follower } = state;
    const leg = line.legs[run.leg];
    if (run.phase === 'dwell') {
      run.dwellLeft -= dt;
      run.v = 0;
      if (run.hold > 0) { run.hold -= dt; run.dwellLeft = Math.max(run.dwellLeft, 0.01); }
      else if (run.dwellLeft <= 0) {
        // a departure waits for a clear block
        const ev = run.cur;
        departOrAdvance(run, state);
        if (run.phase === 'move' && ev) {
          const limit = authority(run, state);
          if (limit < run.s + 1 && limit !== Infinity) { run.phase = 'dwell'; run.dwellLeft = 1; run.waiting = true; return; }
          run.waiting = false;
        }
      }
    } else if (run.phase === 'transfer') {
      run.transferLeft -= dt;
      if (run.transferLeft <= 0) {
        const nextEvent = line.profile.stops[run.next];
        run.leg = nextEvent.leg;
        run.s = line.legs[run.leg].stops[0].s;
        run.v = 0;
        run.phase = 'dwell';
        run.cur = nextEvent;
        run.next = nextEvent.global + 1;
        run.dwellLeft = nextEvent.dwell;
        emit('leg', { run, leg: run.leg });
      }
    } else {
      const ev = eventOf(run);
      if (!ev) { finishCycle(run, state); return; }
      const limit = authority(run, state);
      const stopDistance = ev.s - run.s;
      const state_ = run;
      follower.step(state_, dt, { vmax: line.vehicle.cruise, stop: stopDistance, limit: limit - run.s, curve: leg.curve });
      run.waiting = limit - run.s < stopDistance - 1 && run.v < 0.1;
      if (Math.abs(ev.s - run.s) < 0.6 && run.v < 0.5) { run.s = ev.s; run.v = 0; arrive(run, ev); }
    }
    pose(run, line);
  }

  function stepExternal(run, state, dt) {
    // position comes from report(); only the clocks run here
    if (run.phase === 'dwell') {
      if (run.hold > 0) run.hold -= dt;
      else {
        run.dwellLeft -= dt;
        if (run.dwellLeft <= 0 && run.driver === 'ai') departOrAdvance(run, state);
      }
    }
  }

  // ---- public ----------------------------------------------------------------------------------------------------------
  const api = {
    net, fares, queues, get time() { return time; }, get hour() { return hour; }, get runs() { return runs; },
    get stats() { return { ...counters, runs: runs.length, near: nearCount, byLevel: levelCounts() }; },
    period: () => periodAt(hour, periods),
    line: (id) => states.get(id)?.line,
    stop: stopOf,

    on(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      return () => listeners.get(type).delete(fn);
    },

    /** Advance the network. observers: [{x, z}] (the player, a camera). */
    update(dt, { hour: h = hour, observers: obs = [] } = {}) {
      hour = h;
      observers = obs;
      time += dt;
      if (!primed) prime();
      for (const state of states.values()) {
        if (state.suspendedUntil > time) { continue; }
        const headway = headwayAt(state.line.service, hour, periods);
        if (!headway) { if (state.nextDep !== null && state.nextDep < time) state.nextDep = time + 30; continue; }
        let guard = 0;
        while (state.nextDep !== null && time >= state.nextDep && guard++ < 4) {
          spawn(state, state.nextDep);
          state.nextDep += headway;
        }
      }
      // work on a copy: stepping can retire runs
      const snapshot = runs.slice();
      for (const run of snapshot) {
        run.distance = Infinity;
        for (const o of observers) { const d = Math.hypot(run.pose.x - o.x, run.pose.z - o.z); if (d < run.distance) run.distance = d; }
      }
      if (observers.length) promoteNearest(snapshot);
      for (const run of snapshot) {
        if (run.retired) continue;
        const state = states.get(run.line);
        if (run.level !== 'schedule' && !run.pinned && run.riders.size === 0 && run.distance > near * hysteresis) demote(run, state);
        if (run.level === 'schedule') {
          // a timetable position is a function of the clock: runs far from every observer are brought up to date every few frames
          if (run.distance > near * LAZY_RADIUS && lazy(run, dt)) continue;
          stepSchedule(run, state, dt + (run.lagDt ?? 0));
          run.lagDt = 0;
        }
        else if (run.level === 'sim') stepSim(run, state, dt);
        else stepExternal(run, state, dt);
      }
    },

    /** An external run's real position and speed (from the game's vehicle). Detects arrival at the next stop. */
    report(run, { x, z, y = 0, yaw = 0, v = 0, pitch = 0, atStop = false }) {
      const line = lineOf(run);
      const leg = line.legs[run.leg];
      run.pose.x = x; run.pose.y = y; run.pose.z = z; run.pose.yaw = yaw; run.pose.pitch = pitch;
      const prev = run.s;
      const length = leg.path.length;
      const hit = leg.path.project(x, z, { s: leg.path.closed ? ((prev % length) + length) % length : prev, window: 160 });
      let s = hit.s;
      if (leg.path.closed) {
        const base = Math.floor(prev / length) * length;
        s += base;
        if (s - prev > length / 2) s -= length;
        else if (prev - s > length / 2) s += length;
      }
      // never trust a jump: a detour can project somewhere odd
      run.s = Math.abs(s - prev) > 140 ? prev : s;
      run.v = v;
      run.off = hit.distance;
      if (run.phase === 'move') {
        const ev = eventOf(run);
        if (ev && v < 0.7 && (Math.abs(ev.s - run.s) < stopTolerance || (atStop && Math.abs(ev.s - run.s) < stopTolerance * 3))) arrive(run, ev);
      } else if (run.phase === 'dwell' && run.driver === 'player' && v > 1.5) {
        run.dwellLeft = Math.max(0, run.dwellLeft);
        departOrAdvance(run, states.get(run.line));
      }
      return run;
    },

    /** The game handed a run to the player (or back). */
    setDriver(run, driver) {
      run.driver = driver;
      run.pinned = driver === 'player';
      if (driver === 'player' && run.level === 'schedule') promote(run, states.get(run.line));
      if (driver === 'player') run.level = 'external';
    },

    /** Make a run exist now at its place in the timetable (e.g. the next bus the player is waiting for). */
    ensureNear(run) {
      if (run.level === 'schedule') promote(run, states.get(run.line));
      return run.level !== 'schedule';
    },

    /** Re-tune the near radius and the cap on fully simulated vehicles (quality tiers). */
    configure(next = {}) {
      if (Number.isFinite(next.near)) near = next.near;
      if (Number.isFinite(next.maxNear)) maxNear = next.maxNear;
    },
    get near() { return near; },
    get maxNear() { return maxNear; },
    /** The game's vehicle for an external run vanished: fall back to the timetable without calling hooks.detach. */
    release(run) {
      if (run.level === 'external' && !run.retired) demote(run, states.get(run.line), true);
    },

    /** The game took over / refused the attachment after the fact. */
    setLevel(run, level) { run.level = level; },

    /** Put the run's dwell on hold for `seconds` (police boarding, a blocked door, an incident). */
    holdAtStop(run, seconds) { run.hold = Math.max(run.hold, seconds); },

    // riders
    board(run, { rider = 'player', now = time } = {}) {
      const ev = run.phase === 'dwell' ? run.cur : null;
      const line = lineOf(run);
      const handle = { id: `rider${nextId++}`, run, name: rider, boardedAt: now, from: ev?.id ?? null, ticket: null, line: line.id };
      run.riders.add(handle);
      run.load++;
      run.pinned = true;
      return handle;
    },
    alight(handle) {
      handle.run.riders.delete(handle);
      handle.run.load = Math.max(0, handle.run.load - 1);
      if (handle.run.riders.size === 0 && handle.run.driver !== 'player') handle.run.pinned = false;
      return handle;
    },
    /** Jump a run to the arrival at a stop of the timetable (fast travel). Returns seconds of timetable skipped. */
    skipTo(run, stopGlobal) {
      const line = lineOf(run);
      const ev = line.profile.stops[stopGlobal];
      if (!ev) return 0;
      const before = equivalentElapsed(run, line);
      const e = ev.arrive;
      if (run.level === 'schedule') run.delay = (time - run.dep) - e;
      else {
        run.leg = ev.leg;
        run.s = ev.s;
        run.v = 0;
        run.phase = 'move';
        run.next = ev.global;
        run.hold = 0;
        // a skip passes the stops in between without serving them
        arrive(run, ev);
        run.dep = time - e;
        pose(run, line);
      }
      return e - before;
    },
    /** Seconds until a run reaches a stop event (timetable terms, includes current lateness). */
    etaTo(run, index) {
      const line = lineOf(run);
      return line.profile.stops[index].arrive - equivalentElapsed(run, line);
    },
    /** Upcoming arrivals at a stop: [{ line, run, eta, headsign }], soonest first. */
    arrivals(stopId, count = 4, { ends = false } = {}) {
      const out = [];
      for (const state of states.values()) {
        const { line } = state;
        const events = line.profile.stops.filter(ev => ev.id === stopId && (ends || ev.role !== 'end'));
        if (!events.length) continue;
        for (const run of state.runs) {
          const eq = equivalentElapsed(run, line);
          for (const ev of events) {
            const eta = ev.arrive - eq;
            if (eta > -1) out.push({ line: line.id, run, eta, event: ev, headsign: line.legs[ev.leg].stops.at(-1).name });
          }
        }
        const headway = headwayAt(line.service, hour, periods);
        if (headway && state.nextDep !== null) {
          for (const ev of events) out.push({ line: line.id, run: null, eta: Math.max(0, state.nextDep - time) + ev.arrive, event: ev, headsign: line.legs[ev.leg].stops.at(-1).name });
        }
      }
      out.sort((a, b) => a.eta - b.eta);
      // the first of each (line, leg) the run list lists is the one that matters
      return out.slice(0, count);
    },
    queue: (stopId) => queues.get(stopOf(stopId), time, hour),

    // disruption
    closeSection(lineId, { leg = 0, s, until, label = '' }) {
      const state = states.get(lineId);
      const closure = { id: nextClosure++, leg, s, until, label };
      state.closures.push(closure);
      emit('closure', { line: lineId, closure });
      return closure.id;
    },
    clearClosure(id) {
      for (const state of states.values()) {
        const at = state.closures.findIndex(c => c.id === id);
        if (at >= 0) { const [closure] = state.closures.splice(at, 1); emit('reopen', { line: state.line.id, closure }); return true; }
      }
      return false;
    },
    suspend(lineId, seconds) { states.get(lineId).suspendedUntil = time + seconds; emit('suspend', { line: lineId, seconds }); },
    delay(run, seconds) { run.delay += seconds; },
    closures(lineId) { return states.get(lineId).closures; },

    /** Signal aspects of a rail leg for lamps. */
    aspects(lineId, leg = 0) {
      const state = states.get(lineId);
      const info = state.line.legs[leg];
      if (!info.blocks) return [];
      const half = state.line.vehicle.length / 2;
      const occupants = [];
      for (const run of state.runs) if (run.leg === leg) occupants.push({ tail: run.s - half });
      for (const c of state.closures) if (c.leg === leg) occupants.push({ tail: c.s });
      return info.blocks.aspects(occupants);
    },
    authority(run) { return authority(run, states.get(run.line)); },

    /** Car poses of a multi-car vehicle, front car first. */
    cars(run, out = []) {
      const line = lineOf(run);
      const n = line.vehicle.cars ?? 1;
      const pitch = line.vehicle.length / n;
      const leg = line.legs[run.leg];
      for (let i = 0; i < n; i++) {
        const target = out[i] ?? (out[i] = {});
        leg.path.at(run.s + ((n - 1) / 2 - i) * pitch, target);
      }
      out.length = n;
      return out;
    },
    /** Nearest stop to a point, optionally of a kind. */
    nearestStop(x, z, { kind, within = Infinity } = {}) {
      let best = null;
      for (const stop of net.stops.values()) {
        if (kind && stop.kind !== kind) continue;
        const d = Math.hypot(stop.at[0] - x, stop.at[1] - z);
        if (d < within && (!best || d < best.distance)) best = { stop, distance: d };
      }
      return best;
    },
    dispose() { listeners.clear(); runs.length = 0; for (const state of states.values()) state.runs.length = 0; },
  };

  function levelCounts() {
    const out = { schedule: 0, sim: 0, external: 0 };
    for (const run of runs) out[run.level]++;
    return out;
  }
  return api;
}
