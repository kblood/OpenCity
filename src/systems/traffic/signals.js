// The all-red interval in which pedestrians may start across (WALK) is marked in the plan. It used to be read off the length
// (an all-red over 4 s): R7-7a-2 cut the real plans' tail to 2.4 s, and real-world pedestrians then waited at every signal for good.
const WALK = 'walk';
const PHASES = Object.freeze([
  ['x', 9], [null, 1.6], ['x:1', 3.8], [null, 1.2], ['x:-1', 3.8], [null, 1.2],
  ['z', 9], [null, 1.6], ['z:1', 3.8], [null, 1.2], ['z:-1', 3.8], [null, 4.5, WALK],
]);
const CYCLE = PHASES.reduce((sum, [, seconds]) => sum + seconds, 0);

// R7-7a: real-scale plans. Junctions are 30 m across and blocks 90 to 140 m, so a car needs a longer green to clear a queue than the
// 96 m grid's 9 s, and the cycle ends in the same 4.5 s all-red walk interval as the legacy one. A junction where an arterial meets
// a smaller street favours the arterial (21 s to 8 s in a 51.5 s cycle, down from 34 s to 12 s in 69 s: a car arriving at random waits half as long) so the through road keeps moving; protected lefts follow each through green.
// The walk interval is marked, not inferred from its length: the real plans' tail was 2.4 s, under the old `> 4` s test, so no real
// junction ever showed a walk signal and walkers waited at every signalled corner until they were recycled. 4.5 s also lets the
// last protected left clear the 30 m junction before the crossing opens (canCross waits for an empty junction).
const makePlan = (x, z) => Object.freeze([
  ['x', x], [null, 1.3], ['x:1', 3.1], [null, 1], ['x:-1', 3.1], [null, 1],
  ['z', z], [null, 1.3], ['z:1', 3.1], [null, 1], ['z:-1', 3.1], [null, 4.5, WALK],
]);
export const REAL_PHASES = makePlan(12, 12);
const MAJOR = Object.freeze({ x: makePlan(21, 8), z: makePlan(8, 21) });
/** The plan of a real junction whose through street runs along `major` ('x' or 'z'); an even plan when neither street outranks. */
export const realPlan = major => MAJOR[major] ?? REAL_PHASES;
// On a major street the junctions' greens are staggered by the time a platoon needs to drive between them (GREEN_WAVE m/s), so a
// car holding the speed limit keeps meeting green along the arterial; a plan without an axis keeps the legacy position hash.
const GREEN_WAVE = 16;
const planAxis = new Map([[MAJOR.x, 'x'], [MAJOR.z, 'z']]);
const planCycle = new Map([[PHASES, CYCLE], ...[REAL_PHASES, MAJOR.x, MAJOR.z].map(plan => [plan, plan.reduce((sum, [, seconds]) => sum + seconds, 0)])]);

export function signalPhase(now, offset = 0, plan = PHASES) {
  const cycle = planCycle.get(plan) ?? CYCLE;
  let time = ((now + offset) % cycle + cycle) % cycle;
  for (const [green, duration, walk] of plan) {
    if (time < duration) return { green, pedestrian: walk === WALK, remaining: duration - time };
    time -= duration;
  }
  return { green: null, pedestrian: true, remaining: 0 };
}

export function signalOffset(intersection, plan = PHASES) {
  const axis = planAxis.get(plan);
  if (axis) {
    const cycle = planCycle.get(plan);
    return ((-intersection[axis] / GREEN_WAVE) % cycle + cycle) % cycle;
  }
  return Math.abs(intersection.x * 0.073 + intersection.z * 0.047) % (planCycle.get(plan) ?? CYCLE);
}

export function gapAccepted({ turn, occupied, first = true, stoppedFor = Infinity, approaching = Infinity, stop = false }) {
  return !occupied && first && (!stop || stoppedFor >= 0.85) && approaching >= (turn === 'left' ? 3.6 : 2.5);
}
