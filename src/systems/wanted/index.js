import { SIMULATION_TIERS } from '../scheduler/index.js';
import { describeVehicle, matchesDescription, searchStatus } from '../../vendor/extensions/police-response/index.js';

export const CRIME_HEAT = Object.freeze({ gunshot: 24, assault: 22, killing: 46, carjack: 36, breakIn: 27, carAlarm: 10, policeAssault: 53, mugging: 28, storeRobbery: 56, vandalism: 6,
  // V2 social: a victim's call about the player's insults or following (two calls make a star), or about a gun pointed at them.
  harassment: 11, menacing: 21 });
export const STAR_THRESHOLDS = Object.freeze([20, 52, 94, 146, 205]);
export const WANTED_QUALITY = Object.freeze({
  HIGH: { units: 5, officers: 4, roadblocks: 2, hz: 8 },
  MEDIUM: { units: 4, officers: 3, roadblocks: 2, hz: 6 },
  LOW: { units: 3, officers: 2, roadblocks: 1, hz: 5 },
  MINIMAL: { units: 2, officers: 1, roadblocks: 1, hz: 4 },
});
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
export const heatStars = heat => STAR_THRESHOLDS.filter(threshold => heat >= threshold).length;

export function createWantedSystem({ emit = () => {}, onReport = () => {}, quietSeconds = 12, escapeRange = 56, coolRate = 20, rangeScale = 1 } = {}) {
  // R7-7b: the sight ranges and the escape radius are tuned for 48 m blocks; `rangeScale` stretches them for a real city's 200 m blocks.
  escapeRange *= rangeScale;
  const pending = new Map();
  let time = 0, heat = 0, lastSeen = null, lastContact = -Infinity, lastCrime = -Infinity, state = 'clear';
  let reported = 0, escaped = 0;
  let previousStars = 0;
  let description = null, changedDescription = false, searchRadius = 0, heading;
  let lastObserver = null, lastObservedAt = -Infinity;

  function sighting(position, vehicle, direction, through, now, firstReport = false) {
    lastSeen = { ...position };
    lastContact = now;
    heading = direction;
    lastObserver = through;
    lastObservedAt = now;
    const changed = vehicle ? !matchesDescription(description, vehicle) : Boolean(description);
    description = vehicle;
    if ((changed || firstReport) && heat >= STAR_THRESHOLDS[0]) emit('wanted:description', { description, heading });
  }

  function setState(next) {
    if (state === next) return;
    state = next;
    emit('wanted:state', { state, stars: heatStars(heat), lastSeen });
  }

  return {
    crime(type, position, witnesses = [], at = time, { vehicle, heading } = {}) {
      if (!CRIME_HEAT[type]) return false;
      const witness = witnesses.find(item => item && item.id != null && item.canReport !== false);
      if (!witness) return false;
      const key = type === 'gunshot' ? type : `${type}:${witness.id}`;
      if (pending.has(key) || pending.size >= 24) return false;
      const delay = Math.max(0, witness.delay ?? 1.5);
      pending.set(key, { type, position: { ...position }, witness, at: at + delay, vehicle: describeVehicle(vehicle), heading });
      onReport(witness, at + delay);
      return true;
    },
    tick(now, { position, vehicle, heading: direction, units = [], visible = () => false, validWitness = () => true } = {}) {
      const dt = Math.min(1, Math.max(0, now - time));
      time = now;
      for (const [key, report] of pending) {
        if (now < report.at) continue;
        pending.delete(key);
        if (!validWitness(report.witness)) continue;
        const firstReport = heat < STAR_THRESHOLDS[0];
        heat = Math.min(230, heat + CRIME_HEAT[report.type]);
        lastCrime = now;
        sighting(report.position, report.vehicle, report.heading, report.witness.id, now, firstReport);
        reported++;
        emit('wanted:reported', { type: report.type, witness: report.witness.id, heat, position: { ...lastSeen }, description, heading });
      }
      if (heat >= STAR_THRESHOLDS[0] && position) {
        const current = describeVehicle(vehicle);
        const mismatch = description ? !matchesDescription(description, current) : Boolean(current);
        const contact = units.find(unit => {
          const distance = dist(unit.position, position);
          const continuous = unit.id === lastObserver && now - lastObservedAt < .8;
          const recognizes = !mismatch || continuous || !unit.air && distance < 7;
          return recognizes && distance < (unit.range ?? 44) * rangeScale && visible(unit, position);
        });
        if (contact) sighting(position, current, direction, contact.id, now);
        const changed = Boolean(description && current && mismatch && !contact);
        if (changed !== changedDescription) {
          changedDescription = changed;
          emit('wanted:description-match', { changed, description });
        }
        const search = searchStatus({ origin: lastSeen, position, unseenSeconds: now - lastContact,
          radius: escapeRange, quietSeconds, changedDescription });
        searchRadius = search.searchRadius;
        if (contact || !changedDescription && now - lastCrime < 2) setState('pursuit');
        else if (search.lost) {
          setState('cooling');
          heat = Math.max(0, heat - coolRate * (changedDescription ? 2 : 1) * dt);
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
        description = null;
        changedDescription = false;
        heading = undefined;
        lastObserver = null;
        lastObservedAt = -Infinity;
        escaped++;
        setState('clear');
        emit('wanted:escaped', { time });
      }
    },
    get active() { return heat >= STAR_THRESHOLDS[0] || pending.size > 0; },
    get stars() { return heatStars(heat); },
    get state() { return state; },
    get lastSeen() { return lastSeen && { ...lastSeen }; },
    get heading() { return heading; },
    get description() { return heat >= STAR_THRESHOLDS[0] ? description : null; },
    get changedDescription() { return changedDescription; },
    stats() {
      return { heat, stars: heatStars(heat), state, reported, escaped, pending: pending.size, lastSeen,
        description, changedDescription, heading, searchRadius: state === 'search' ? searchRadius : 0 };
    },
    clear() {
      pending.clear();
      heat = previousStars = 0;
      lastSeen = null;
      description = null;
      changedDescription = false;
      heading = undefined;
      lastObserver = null;
      lastContact = lastCrime = lastObservedAt = -Infinity;
      setState('clear');
      emit('wanted:stars', { stars: 0, heat: 0 });
    },
  };
}

export default function wantedExtension(options = {}) {
  let system, time = 0;
  return { id: 'wanted', quality: SIMULATION_TIERS,
    init(ctx) { return system = createWantedSystem({ ...options, emit: ctx.emit }); },
    update(dt) { time += dt; if (system.active) system.tick(time, options.observe?.()); },
    dispose() { system?.clear(); } };
}
