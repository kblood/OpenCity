import { createActivityVisuals } from './visuals.js';
import { createTaxiJob } from './taxi.js';
import { createStreetRaces } from './race.js';
import { createStuntJumps } from './jumps.js';
import { nearbyIndex } from './progress.js';
import { createEmergencyJobs } from '../emergency/jobs.js';
import { createPrompt } from '../../vendor/extensions/onboarding/index.js';
import './style.css';

const milestones = new Map([[6, 40], [12, 70], [18, 110], [24, 180]]);
const number = value => Math.floor(value).toLocaleString();
const distance = metres => metres < 1000 ? `${number(metres)} m` : `${(metres / 1000).toFixed(2)} km`;

export function mountActivities({ parent, scene, physics, courses, progress, vehicles, combat, life, economy,
  wallet, host, navigation, missionActive, key }) {
  const visuals = createActivityVisuals(scene, physics, courses);
  const hud = document.createElement('aside');
  hud.className = 'activity-hud';
  hud.hidden = true;
  const status = document.createElement('div');
  const notice = document.createElement('div');
  notice.setAttribute('role', 'status');
  hud.append(status, notice);
  parent.append(hud);
  const statusPrompt = createPrompt(status); // "J · Night Sprint · …" and "Shift+J · Start taxi shift" get key caps

  const findNearby = nearbyIndex(courses.finds);
  const shown = new Set();
  const stolen = new Set();
  let now = 0, last, lastSample = -Infinity, sampleX, sampleY, sampleZ, movingAs, lastTier;
  let reportText = '', reportUntil = 0, route;
  const mark = (id, position, kind) => host.emit('map:marker', { id: 'c7-' + id, position, kind });
  function report(text) {
    reportText = text;
    reportUntil = now + 5200;
  }
  function guide(point, kind) {
    if (point) {
      route = point;
      navigation.set(route);
    } else {
      if (route && navigation.waypoint === route) navigation.set(null);
      route = undefined;
    }
    mark('fare', point, kind);
    visuals.setTaxi(point);
  }
  const taxi = createTaxiJob({ fares: courses.fares, vehicles, pedestrians: combat.pedestrians,
    life, host, wallet, progress, guide, report, key });
  const races = createStreetRaces({ courses: courses.races, vehicles, life, wallet, progress, mark, visuals, report, key });
  const jumps = createStuntJumps({ courses: courses.jumps, progress, wallet, mark, report });
  const emergency = createEmergencyJobs({ sites: courses.emergency, scene, vehicles, combat, life,
    host, wallet, progress, guide, mark, report, key });
  const busy = () => taxi.active || races.active || emergency.active;

  for (const race of courses.races) mark(race.id, race.grid, 'race-start');
  function resetSample() {
    sampleX = sampleY = sampleZ = undefined;
    movingAs = undefined;
    lastSample = -Infinity;
  }
  function reset() {
    taxi.cancel();
    races.cancel();
    emergency.cancel();
    jumps.reset();
    stolen.clear();
    resetSample();
    reportText = '';
    reportUntil = 0;
    for (const id of shown) mark(id, null);
    shown.clear();
    visuals.showFinds(new Set());
    for (const ramp of courses.jumps) mark(ramp.id, ramp, progress.has('jumps', ramp.id) ? 'jump-done' : 'jump');
  }
  reset();
  const off = [
    host.on('vehicle:break-in', ({ id }) => stolen.add(id)),
    host.on('vehicle:carjacked', ({ id }) => stolen.add(id)),
    host.on('vehicle:entered', ({ vehicleId, occupantId }) => {
      if (occupantId === 'player' && stolen.delete(vehicleId)) progress.add('stolen');
    }),
    host.on('city:quick-load', reset),
  ];

  function visit(position, mode, tier) {
    const { x, y, z } = position;
    if (sampleX === x && sampleY === y && sampleZ === z && mode === movingAs && tier === lastTier) return false;
    if (movingAs === mode && mode) {
      const delta = Math.hypot(x - sampleX, z - sampleZ);
      if (delta < 18) progress.add(mode, delta);
    }
    sampleX = x;
    sampleY = y;
    sampleZ = z;
    movingAs = mode;
    lastTier = tier;
    const nearby = new Set();
    let changed = false;
    const radius = visuals.radius(tier);
    findNearby(x, z, radius, token => {
      if (progress.has('finds', token.id)) return;
      if (mode === 'walked' && Math.abs(y - token.y) < 1.1 && Math.hypot(x - token.x, z - token.z) <= .85) {
        progress.complete('finds', token.id);
        const count = progress.count('finds');
        const cash = milestones.get(count);
        if (cash) wallet.credit(cash);
        report(`Atlas tab found · ${count}/${courses.finds.length}${cash ? ` · $${cash} reward` : ''}`);
        return;
      }
      nearby.add(token.id);
      if (!shown.has(token.id)) {
        shown.add(token.id);
        mark(token.id, token, 'atlas-tab');
        changed = true;
      }
    });
    for (const id of shown) if (!nearby.has(id)) {
      shown.delete(id);
      mark(id, null);
      changed = true;
    }
    if (changed) visuals.showFinds(nearby);
    return changed;
  }

  return {
    get active() { return busy(); },
    resetSample,
    cue: jumps.cue,
    action(code, shifted) {
      if (code !== 'KeyJ' || missionActive()) return false;
      const car = vehicles.driver ? vehicles.current : null;
      if (!taxi.active && !races.active && emergency.action(car, shifted)) return true;
      if (emergency.active) return false;
      if (shifted) {
        if (races.active || !car && !taxi.active) return false;
        taxi.toggle(car);
        return true;
      }
      return !taxi.active && races.action(car);
    },
    tick(time, playing, tier) {
      now = time;
      const dt = last === undefined ? 0 : Math.min(.25, (now - last) / 1000);
      last = now;
      if (combat.dead || economy.arresting) {
        if (busy()) reset();
        if (movingAs) resetSample();
        hud.hidden = true;
        return false;
      }
      const car = vehicles.driver ? vehicles.current : null;
      let changed = false;
      let text = '';
      if (playing) {
        if (now - lastSample >= 90) {
          lastSample = now;
          changed = visit(vehicles.target, car ? 'driven' : vehicles.driving ? null : 'walked', tier);
        }
        if (car) jumps.tick(now, car);
        if (taxi.active) text = taxi.tick(dt, car);
        else if (races.active) text = races.tick(dt, car);
        else if (emergency.active) text = emergency.tick(dt, car, tier);
        else if (!missionActive()) {
          text = emergency.prompt(car) || races.prompt(vehicles.target, car);
          if (!text && car && vehicles.passengerEntry(car.id) && Math.abs(car.speed) < .5) text = `Shift + ${key()} · Start taxi shift`;
        }
      } else if (movingAs) {
        resetSample();
      }
      const message = now < reportUntil ? reportText : '';
      if (statusPrompt.set(text || null)) changed = true;
      status.hidden = false;
      if (notice.textContent !== message) { notice.textContent = message; changed = true; }
      hud.hidden = !text && !message;
      return changed;
    },
    rows() {
      const { stats } = progress.capture();
      return [
        ['Distance driven', distance(stats.driven)], ['Distance walked', distance(stats.walked)],
        ['Cars stolen', number(stats.stolen)], ['Stunt jumps', `${stats.jumps} / ${courses.jumps.length}`],
        ['Races won', `${number(stats.wins)} · ${progress.count('races')}/${courses.races.length} courses`],
        ['Taxi fares', number(stats.fares)], ['Money earned', '$' + number(stats.earned)],
        ['Paramedic levels', number(stats.medicLevels)], ['Firefighter levels', number(stats.fireLevels)],
        ['Atlas tabs', `${progress.count('finds')} / ${courses.finds.length}`],
      ];
    },
    inspect: () => ({ taxi: taxi.inspect(), race: races.inspect(), jump: jumps.inspect(), emergency: emergency.inspect(), progress: progress.capture() }),
    dispose() {
      for (const unsubscribe of off) unsubscribe();
      taxi.dispose();
      races.dispose();
      emergency.dispose();
      visuals.dispose();
      hud.remove();
    },
  };
}
