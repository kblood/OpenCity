// Scoring a driver (a player running a bus or train route as a job). Engine-free: the game feeds it events and samples.
//
//   const shift = createShift({ fare: 2.5, base: 40 });
//   shift.stop({ lateness: 6, offset: 1.2, boarded: 5, alighted: 3, doorsOpen: true })
//   shift.sample(dt, { v, a, limit })      // smoothness and speeding
//   shift.violation('red-signal')
//   shift.summary() -> { score 0..100, pay, stops, onTime, ... }
export function createShift({ base = 30, perStop = 6, perPassenger = 1.2, onTimeWindow = 25, stopTolerance = 3.5 } = {}) {
  const state = { stops: 0, onTime: 0, missed: 0, early: 0, passengers: 0, speeding: 0, harsh: 0, violations: [], distanceOffsets: [], time: 0, lateTotal: 0 };
  return {
    state,
    stop({ lateness = 0, offset = 0, boarded = 0, alighted = 0, served = true }) {
      state.stops++;
      state.passengers += boarded + alighted;
      state.lateTotal += Math.max(0, lateness);
      if (!served) { state.missed++; return; }
      if (Math.abs(offset) > stopTolerance) state.distanceOffsets.push(offset);
      if (lateness < -onTimeWindow) state.early++;
      else if (lateness <= onTimeWindow) state.onTime++;
    },
    sample(dt, { v = 0, a = 0, limit = Infinity }) {
      state.time += dt;
      if (v > limit * 1.1 + 1) state.speeding += dt;
      if (Math.abs(a) > 3.2) state.harsh += dt;
    },
    violation(kind) { state.violations.push(kind); },
    summary() {
      const s = state, stops = Math.max(1, s.stops);
      const punctual = s.onTime / stops;
      const penalty = Math.min(0.5, s.speeding / Math.max(30, s.time) * 2) + Math.min(0.3, s.harsh / Math.max(30, s.time) * 3) + Math.min(0.4, s.violations.length * 0.12) + Math.min(0.3, s.distanceOffsets.length / stops * 0.3) + s.missed / stops * 0.3;
      const score = Math.round(Math.max(0, Math.min(1, punctual * 0.7 + 0.3 - penalty)) * 100);
      const pay = Math.max(0, Math.round((base + s.stops * perStop + s.passengers * perPassenger) * (0.4 + 0.6 * score / 100)));
      return { score, pay, stops: s.stops, onTime: s.onTime, early: s.early, missed: s.missed, passengers: s.passengers, speeding: s.speeding, harsh: s.harsh, violations: [...s.violations], late: s.lateTotal };
    },
  };
}
