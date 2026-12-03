import { SIMULATION_TIERS } from '../scheduler/index.js';

export const CRIME_HEAT = Object.freeze({ gunshot: 24, assault: 22, killing: 46, carjack: 36, breakIn: 27, policeAssault: 53, mugging: 28, storeRobbery: 56 });
export const STAR_THRESHOLDS = Object.freeze([20, 52, 94, 146, 205]);
export const WANTED_QUALITY = Object.freeze({
  HIGH: { units: 5, officers: 4, roadblocks: 2, hz: 8 },
  MEDIUM: { units: 4, officers: 3, roadblocks: 2, hz: 6 },
  LOW: { units: 3, officers: 2, roadblocks: 1, hz: 5 },
  MINIMAL: { units: 2, officers: 1, roadblocks: 1, hz: 4 },
});
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
export const heatStars = heat => STAR_THRESHOLDS.filter(threshold => heat >= threshold).length;

export function createWantedSystem({ emit = () => {}, onReport = () => {}, quietSeconds = 12, escapeRange = 56, coolRate = 8 } = {}) {
  const pending = new Map();
  let time = 0, heat = 0, lastSeen = null, lastContact = -Infinity, lastCrime = -Infinity, state = 'clear';
  let reported = 0, escaped = 0;
  let previousStars = 0;

  function setState(next) {
    if (state === next) return;
    state = next;
    emit('wanted:state', { state, stars: heatStars(heat), lastSeen });
  }

  return {
    crime(type, position, witnesses = [], at = time) {
      if (!CRIME_HEAT[type]) return false;
      const witness = witnesses.find(item => item && item.id != null && item.canReport !== false);
      if (!witness) return false;
      const key = type === 'gunshot' ? type : `${type}:${witness.id}`;
      if (pending.has(key) || pending.size >= 24) return false;
      const delay = Math.max(0, witness.delay ?? 1.5);
      pending.set(key, { type, position: { ...position }, witness, at: at + delay });
      onReport(witness, at + delay);
      return true;
    },
    tick(now, { position, units = [], visible = () => false, validWitness = () => true } = {}) {
      const dt = Math.min(1, Math.max(0, now - time));
      time = now;
      for (const [key, report] of pending) {
        if (now < report.at) continue;
        pending.delete(key);
        if (!validWitness(report.witness)) continue;
        heat = Math.min(230, heat + CRIME_HEAT[report.type]);
        lastSeen = report.position;
        lastCrime = lastContact = now;
        reported++;
        emit('wanted:reported', { type: report.type, witness: report.witness.id, heat, position: { ...lastSeen } });
      }
      if (heat >= STAR_THRESHOLDS[0] && position) {
        const contacted = units.some(unit => dist(unit.position, position) < (unit.range ?? 44) && visible(unit, position));
        if (contacted) {
          lastSeen = { ...position };
          lastContact = now;
        }
        const close = units.some(unit => dist(unit.position, position) < escapeRange);
        if (contacted || now - lastCrime < 2) setState('pursuit');
        else if (now - lastContact < quietSeconds || (close && now - lastContact < quietSeconds + 8)) setState('search');
        else if (!close || lastSeen && dist(lastSeen, position) > escapeRange * 1.25) {
          setState('cooling');
          heat = Math.max(0, heat - coolRate * dt);
        } else setState('search');
      }
      const stars = heatStars(heat);
      if (stars !== previousStars) {
        previousStars = stars;
        emit('wanted:stars', { stars, heat });
      }
      if (!stars && state !== 'clear') {
        heat = 0;
        lastSeen = null;
        escaped++;
        setState('clear');
        emit('wanted:escaped', { time });
      }
    },
    get active() { return heat > 0 || pending.size > 0; },
    get stars() { return heatStars(heat); },
    get state() { return state; },
    get lastSeen() { return lastSeen && { ...lastSeen }; },
    stats() {
      return { heat, stars: heatStars(heat), state, reported, escaped, pending: pending.size, lastSeen,
        searchRadius: state === 'search' ? Math.min(72, 12 + Math.max(0, time - lastContact) * 2.5) : 0 };
    },
    clear() {
      pending.clear();
      heat = previousStars = 0;
      lastSeen = null;
      lastContact = lastCrime = -Infinity;
      setState('clear');
      emit('wanted:stars', { stars: 0, heat: 0 });
    },
  };
}

export default function wantedExtension(options = {}) {
  let system, time = 0;
  return { id: 'wanted', quality: SIMULATION_TIERS,
    init(ctx) { return system = createWantedSystem({ ...options, emit: ctx.emit }); },
    update(dt) { if (system.active) system.tick(time += dt, options.observe?.()); },
    dispose() { system?.clear(); } };
}
