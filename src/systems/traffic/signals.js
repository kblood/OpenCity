const PHASES = Object.freeze([
  ['x', 9], [null, 1.6], ['x:1', 3.8], [null, 1.2], ['x:-1', 3.8], [null, 1.2],
  ['z', 9], [null, 1.6], ['z:1', 3.8], [null, 1.2], ['z:-1', 3.8], [null, 4.5],
]);
const CYCLE = PHASES.reduce((sum, [, seconds]) => sum + seconds, 0);

export function signalPhase(now, offset = 0) {
  let time = ((now + offset) % CYCLE + CYCLE) % CYCLE;
  for (const [green, duration] of PHASES) {
    if (time < duration) return { green, pedestrian: !green && duration > 4, remaining: duration - time };
    time -= duration;
  }
  return { green: null, pedestrian: true, remaining: 0 };
}

export function signalOffset(intersection) {
  return Math.abs(intersection.x * 0.073 + intersection.z * 0.047) % CYCLE;
}

export function gapAccepted({ turn, occupied, first = true, stoppedFor = Infinity, approaching = Infinity, stop = false }) {
  return !occupied && first && (!stop || stoppedFor >= 0.85) && approaching >= (turn === 'left' ? 3.6 : 2.5);
}
