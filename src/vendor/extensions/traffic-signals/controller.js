// Actuated (semi-actuated) traffic signal controller. Engine-agnostic, deterministic and serialisable.
//
// One controller runs one junction. It is a single-ring sequence of STAGES; each stage gives one movement group the green
// (`green` is the group name the game's lanes carry, e.g. 'x', 'x:1' for a protected left, 'z'). Between stages comes a clearance
// interval (nobody green), and on demand an exclusive pedestrian interval.
//
//   stage.min      shortest green, seconds (the queue discharge)
//   stage.max      longest green once another movement is waiting, counted from the later of the green's start and the first
//                  conflicting call (Infinity: the stage never gives way)
//   stage.gap      green extension per vehicle actuation: after `min` the green ends once no actuation arrived for `gap` seconds
//                  (0: it ends at `min`)
//   stage.clear    clearance after the stage, seconds
//   stage.recall   true: the stage is called every cycle (a main road); false: it needs a detector call
//
// The controller is driven by plain data the host builds from its own detectors, once per update:
//   readings[stageId] = { call, extend }
//       call    a vehicle is waiting, or arriving, for this stage (latched until the stage is served)
//       extend  a vehicle is in the stage's extension zone now (its approach, the dilemma zone included): restarts the gap timer
//   pedestrian  a pedestrian is waiting to cross (latched until a pedestrian interval has been served; at most one per `lockout`)
//
// Time is an integer count of `step` seconds (default 0.1), so every comparison is exact and the same readings at the same update
// times give the same phases on every machine. `advance(now, readings, pedestrian)` runs the ticks up to `now`, using those
// readings for all of them; `snapshot()` / `restore()` round-trip the full state as plain JSON.
//
// Optional coordination (a green wave), `coordination: { cycle, offset, yield, stage }`: `stage` (the main street) hands the green on
// only once the junction's local clock, (time + offset) mod cycle, has passed `yield`; every other stage may start only after that
// point and is forced off when the clock wraps. Offsets staggered by the travel time between junctions make a platoon released by
// one find the next green. With no side-street demand the main street still rests green.

const DEFAULTS = Object.freeze({ step: 0.1, history: 48, maxCatchUp: 120 });
const PED = -1;

const ticks = (seconds, step) => Math.max(0, Math.round(seconds / step));

/** The plan with every field filled in; throws on one that cannot run. */
export function normalizePlan(plan) {
  if (!plan || !Array.isArray(plan.stages) || !plan.stages.length) throw new Error('signal plan needs stages');
  const seen = new Set();
  const stages = plan.stages.map(raw => {
    const stage = { id: raw.id ?? raw.green, green: raw.green, min: raw.min ?? 6, max: raw.max ?? 30, gap: raw.gap ?? 2,
      clear: raw.clear ?? 2.3, recall: Boolean(raw.recall) };
    if (typeof stage.id !== 'string' || !stage.id || typeof stage.green !== 'string') throw new Error('signal stage needs an id and a green group');
    if (seen.has(stage.id)) throw new Error(`duplicate signal stage ${stage.id}`);
    seen.add(stage.id);
    if (!(stage.min >= 0) || !(stage.max >= stage.min) || !(stage.gap >= 0) || !(stage.clear >= 0)) throw new Error(`bad timing on stage ${stage.id}`);
    return Object.freeze(stage);
  });
  const rest = plan.rest === undefined ? 'last' : plan.rest;
  if (rest !== 'last' && !seen.has(rest)) throw new Error(`rest stage ${rest} is not a stage`);
  const pedestrian = plan.pedestrian === false ? null : Object.freeze({ walk: 5, clear: 1, lockout: 24, ...plan.pedestrian });
  let coordination = null;
  if (plan.coordination) {
    coordination = Object.freeze({ cycle: 50, offset: 0, yield: 0, stage: stages[0].id, ...plan.coordination });
    if (!seen.has(coordination.stage)) throw new Error(`coordinated stage ${coordination.stage} is not a stage`);
  }
  return Object.freeze({ stages: Object.freeze(stages), rest, pedestrian, coordination });
}

export function createSignalController(config, options = {}) {
  const plan = normalizePlan(config);
  const { step, history: historySize, maxCatchUp } = { ...DEFAULTS, ...options };
  const stages = plan.stages;
  const count = stages.length;
  const t = seconds => ticks(seconds, step);
  const index = new Map(stages.map((stage, i) => [stage.id, i]));
  const minT = stages.map(stage => t(stage.min));
  const maxT = stages.map(stage => Number.isFinite(stage.max) ? t(stage.max) : Infinity);
  const gapT = stages.map(stage => t(stage.gap));
  const clearT = stages.map(stage => Math.max(1, t(stage.clear)));
  const ped = plan.pedestrian && { walk: Math.max(1, t(plan.pedestrian.walk)), clear: t(plan.pedestrian.clear), lockout: t(plan.pedestrian.lockout) };
  const wave = plan.coordination && { cycle: Math.max(1, t(plan.coordination.cycle)), offset: t(plan.coordination.offset),
    yield: t(plan.coordination.yield), stage: index.get(plan.coordination.stage) };
  const restAt = plan.rest === 'last' ? -1 : index.get(plan.rest);

  // The whole state is integers, booleans and short arrays, so snapshot() is a copy.
  let tick = 0, started = false;
  let at = 0;                 // stage index of the current (or last) green
  let mode = 'green';         // 'green' | 'clear' | 'ped' | 'pedclear'
  let elapsed = 0;            // ticks in the current mode
  let conflictAt = null;      // tick when a conflicting call first appeared during this green
  let lastExtend = 0;         // tick of the last extension actuation on the current stage
  let pedCall = false, lastPed = -1e9;
  const calls = new Array(count).fill(false);
  const history = [];         // [tick, green, pedestrian], one row each time what the signal shows changes

  const greenNow = () => mode === 'green' ? stages[at].green : null;

  function record() {
    const green = greenNow(), pedestrian = mode === 'ped', last = history.at(-1);
    if (last && last[1] === green && last[2] === pedestrian) return;
    history.push([tick, green, pedestrian]);
    if (history.length > historySize) history.shift();
  }

  const clock = () => ((tick + wave.offset) % wave.cycle + wave.cycle) % wave.cycle;
  const pedDue = () => Boolean(ped && pedCall && tick - lastPed >= ped.lockout);

  // The stage wanted after `from`: the pedestrian interval when due, else the next stage in order with a call or a recall, else null.
  function pick(from) {
    if (pedDue()) return PED;
    for (let k = 1; k < count; k++) {
      const j = (from + k) % count;
      if (!calls[j] && !stages[j].recall) continue;
      if (wave && j !== wave.stage && clock() < wave.yield) continue;
      return j;
    }
    return null;
  }

  function beginGreen(j) {
    at = j; mode = 'green'; elapsed = 0; conflictAt = null; lastExtend = tick; calls[j] = false;
  }

  function run(readings, pedestrian) {
    tick++;
    elapsed++;
    if (pedestrian) pedCall = true;
    if (readings) for (let j = 0; j < count; j++) if (readings[stages[j].id]?.call) calls[j] = true;
    if (mode === 'green') {
      if (readings?.[stages[at].id]?.extend) lastExtend = tick;
      const other = pick(at);
      const idle = tick - lastExtend >= gapT[at];
      if (other === null) {
        // nobody else wants the junction: rest here, unless this is not the stage the plan rests on
        const home = restAt >= 0 ? restAt : wave ? wave.stage : at;
        if (home !== at && elapsed >= minT[at] && idle) { mode = 'clear'; elapsed = 0; }
        return;
      }
      if (conflictAt === null) conflictAt = tick;
      if (elapsed < minT[at]) return;
      const forced = tick - conflictAt >= maxT[at];
      let end = idle || forced;
      if (wave) end = at === wave.stage ? end && clock() >= wave.yield : end || clock() < wave.yield;
      if (end) { mode = 'clear'; elapsed = 0; }
      return;
    }
    if (mode === 'clear') {
      if (elapsed < clearT[at]) return;
      let next = pick(at);
      if (next === null) next = restAt >= 0 ? restAt : wave ? wave.stage : at;
      if (next === PED) { mode = 'ped'; elapsed = 0; pedCall = false; lastPed = tick; }
      else beginGreen(next);
      return;
    }
    if (mode === 'ped') {
      if (elapsed < ped.walk) return;
      mode = 'pedclear'; elapsed = 0;
    }
    if (mode === 'pedclear' && elapsed >= ped.clear) { mode = 'clear'; elapsed = clearT[at]; }
  }

  function begin(now) {
    started = true;
    tick = Math.floor(now / step + 1e-9);
    at = restAt >= 0 ? restAt : wave ? wave.stage : 0;
    mode = 'green'; elapsed = minT[at]; conflictAt = null; lastExtend = tick - gapT[at];
    history.length = 0;
    record();
  }

  const api = {
    plan,
    step,
    get tick() { return tick; },
    /** Run to `now`. A first call, a long gap (nobody watched the junction) or time running backwards (a load) starts the junction at rest. */
    advance(now, readings, pedestrian = false) {
      // a first call, a long gap, or time that went back (a load): start at rest
      if (!started || now - tick * step > maxCatchUp || now < tick * step - 2 * step) begin(now);
      const target = Math.floor(now / step + 1e-9);
      while (tick < target) { run(readings, pedestrian); record(); }
      return api;
    },
    /** The signal now: { green, pedestrian, stage, interval, remaining }. `remaining` is only what is fixed (clearance, walk, minimum green). */
    phase() {
      let remaining = 0;
      if (mode === 'clear') remaining = clearT[at] - elapsed;
      else if (mode === 'ped') remaining = ped.walk - elapsed;
      else if (mode === 'green') remaining = minT[at] - elapsed;
      return { green: greenNow(), pedestrian: mode === 'ped', stage: stages[at].id, interval: mode, remaining: Math.max(0, remaining) * step };
    },
    /** What the signal showed at `time`, inside the kept history; null before it. */
    stateAt(time) {
      const when = Math.floor(time / step + 1e-9);
      for (let i = history.length - 1; i >= 0; i--) if (history[i][0] <= when) return { green: history[i][1], pedestrian: history[i][2] };
      return null;
    },
    /** Seconds since `group` last had green (0 while it has it); null when that is older than the kept history. */
    sinceGreen(group, now = tick * step) {
      if (greenNow() === group) return 0;
      for (let i = history.length - 1; i >= 0; i--) {
        if (history[i][1] !== group) continue;
        const ended = history[i + 1];
        return ended ? Math.max(0, now - ended[0] * step) : 0;
      }
      return null;
    },
    /** A pedestrian call between updates (the pedestrian system asks while it waits). */
    callPedestrian() { if (ped) pedCall = true; },
    callStage(id) { const j = index.get(id); if (j !== undefined) calls[j] = true; },
    snapshot() {
      return { v: 1, tick, started, at, mode, elapsed, conflictAt, lastExtend, pedCall, lastPed,
        calls: calls.slice(), history: history.map(row => row.slice()) };
    },
    restore(saved) {
      if (!saved || saved.v !== 1 || saved.calls?.length !== count) throw new Error('signal snapshot does not match this plan');
      ({ tick, started, at, mode, elapsed, conflictAt, lastExtend, pedCall, lastPed } = saved);
      calls.splice(0, count, ...saved.calls);
      history.length = 0;
      history.push(...saved.history.map(row => row.slice()));
      return api;
    },
  };
  return api;
}
