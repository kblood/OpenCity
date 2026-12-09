import { createMissionRunner } from '../missions/runner.js';
import { stopped, upY } from '../vehicles/interaction.js';
import { SERVICES, flatDistance, pointOf, serviceForVehicle } from './config.js';
import { createResponseVisuals } from './visuals.js';

const names = { ambulance: 'Paramedic', fire: 'Firefighter' };

export function createEmergencyJobs({ sites, scene, vehicles, combat, life, host, wallet, progress, guide, mark, report, key }) {
  const pedestrians = combat.pedestrians;
  const patients = pedestrians.emergency;
  const visuals = createResponseVisuals(scene);
  let role, carId, level = 0, after = 0, call, rider, hospital, targetCar, work = 0, ready = false;
  let nextSiren = 0, retryAt = 0, lastCall, nextSite = 0;
  let water = false;
  const runner = createMissionRunner({
    world: () => ready,
    evaluate: (_, complete) => complete,
    enter({ type }) {
      ready = false;
      work = 0;
      if (type === 'hospital') guide(hospital, 'emergency-hospital');
      else guide(call, role === 'fire' ? 'emergency-fire' : 'emergency-patient');
    },
    finish() {
      if (targetCar) {
        vehicles.releaseMissionVehicle(targetCar);
        targetCar = undefined;
      }
      level++;
      const pay = (role === 'fire' ? 115 : 135) + Math.min(level - 1, 8) * 32;
      progress.add(role === 'fire' ? 'fireLevels' : 'medicLevels');
      wallet.credit(pay);
      report(`${names[role]} level ${level} complete · $${pay}`);
      host.emit('emergency:job-complete', { role, level, pay });
      guide(null);
      lastCall = call;
      call = undefined;
      after = 2.4;
    },
  });

  for (const kind of Object.keys(SERVICES)) mark('depot-' + kind, sites[kind].position, 'emergency-' + kind);
  for (const point of sites.hospitals) {
    if (point.id !== 'hospital-1') mark(point.id, point, 'emergency-hospital');
  }

  function clearWater() {
    if (!water) return;
    water = false;
    visuals.clearWater();
  }

  function cancel(message) {
    if (!role) return;
    if (rider) {
      patients.release(rider.id, rider.generation, false);
      vehicles.dropPassenger(carId, rider.id, true);
      pedestrians.crime.release(rider.id);
    }
    if (targetCar) vehicles.releaseMissionVehicle(targetCar);
    vehicles.serviceLights(carId, false, 0);
    host.emit('emergency:siren-stop', { id: carId });
    clearWater();
    guide(null);
    runner.cancel();
    role = carId = call = rider = hospital = targetCar = lastCall = undefined;
    level = after = nextSiren = retryAt = nextSite = 0;
    if (message) report(message);
  }

  function openCall() {
    const position = vehicles.target;
    const occupied = vehicles.obstacles;
    const sitesByDistance = [...sites.calls].sort((a, b) => flatDistance(a, position) - flatDistance(b, position));
    const available = sitesByDistance.filter(point => point !== lastCall && flatDistance(point, position) > 24 &&
      !occupied.some(car => flatDistance(pointOf(car.position), point) < 5));
    const point = available[Math.min(nextSite, available.length - 1)];
    if (!point) { retryAt = life.time + 1; return; }
    if (role === 'ambulance') {
      rider = patients.patient([point.x + 3, .16, point.z], life.time);
      if (!rider) { retryAt = life.time + 1; return; }
      hospital = sites.hospitals.reduce((best, item) => flatDistance(item, point) < flatDistance(best, point) ? item : best);
    } else {
      targetCar = vehicles.spawnMissionVehicle([point.x + .7, 0, point.z], {
        modelId: 'vireo_coupe', locked: true, yaw: point.yaw, ephemeral: true,
      });
    }
    nextSite = Math.min(2, level);
    call = point;
    const limit = Math.max(39, 68 - level * 4);
    runner.start({ objectives: role === 'fire'
      ? [{ type: 'approach', limit }, { type: 'fire', limit: 26 }]
      : [{ type: 'pickup', limit }, { type: 'hospital', limit: Math.max(45, 80 - level * 4) }] });
  }

  function pickup(dt, car) {
    const point = patients.position(rider.id, rider.generation);
    if (!point) return 'The patient is unavailable.';
    if (!stopped(car) || flatDistance(vehicles.target, point) > 6.7) { work = 0; return; }
    work += dt;
    if (work < 1.65) return;
    const pose = vehicles.boardPassenger(carId, rider.id);
    if (!pose) return;
    patients.release(rider.id, rider.generation, true);
    if (!pedestrians.ride(rider.id, pose)) return 'The patient could not board.';
    ready = true;
  }

  function deliver(car) {
    if (ready) return;
    const pose = vehicles.passengerPose(carId, rider.id);
    if (!pose || !pedestrians.ride(rider.id, pose)) return 'The patient left the ambulance.';
    if (!stopped(car) || flatDistance(vehicles.target, hospital) > 5.2) return;
    const exit = vehicles.dropPassenger(carId, rider.id);
    if (!exit) return;
    pedestrians.leaveRide(rider.id, exit, life.time);
    rider = undefined;
    ready = true;
  }

  function fightFire(dt, car, now, quality) {
    clearWater();
    if (ready) return;
    const point = combat.firePoint(targetCar);
    if (!point) return 'The fire spread before it could be contained.';
    if (!stopped(car) || flatDistance(vehicles.target, pointOf(point)) > 12) { work = 0; return; }
    const [x, y, z] = car.position;
    visuals.spray({ x, y: y + 2.7, z }, pointOf(point), now, quality);
    water = true;
    work += dt;
    if (work >= 2.1) ready = combat.extinguish(targetCar);
  }

  function station() {
    if (vehicles.driving) return null;
    return Object.keys(SERVICES).find(kind => flatDistance(sites[kind].position, vehicles.target) < 3.2);
  }

  return {
    get active() { return Boolean(role); },
    cancel,
    action(car, shifted) {
      if (shifted) {
        if (role) { cancel(`${names[role]} shift ended`); return true; }
        const service = serviceForVehicle(car?.id);
        if (!service) return false;
        if (!stopped(car) || upY(car) < .75 || service === 'ambulance' && !vehicles.passengerEntry(car.id)) {
          report('Stop upright with the crew seat clear.');
          return true;
        }
        role = service;
        carId = car.id;
        report(`${names[role]} shift started`);
        return true;
      }
      const kind = station();
      if (!kind || role) return false;
      const site = sites[kind];
      report(life.serviceBayClear(pointOf(site.bay)) && vehicles.issueServiceVehicle(kind, site.bay, site.yaw)
        ? `${SERVICES[kind].name} vehicle ready at the curb` : 'The service bay is blocked.');
      return true;
    },
    prompt(car) {
      const service = serviceForVehicle(car?.id);
      if (service && Math.abs(car.speed) < .5) return `Shift + ${key()} · Start ${names[service].toLowerCase()} shift`;
      const kind = station();
      return kind ? `${key()} · Request ${SERVICES[kind].name} vehicle` : '';
    },
    tick(dt, car, quality) {
      if (car?.id !== carId || car.destroyed || car.engineFire) { cancel('Emergency shift ended'); return ''; }
      const now = life.time;
      vehicles.serviceLights(carId, true, now);
      if (now >= nextSiren) {
        nextSiren = now + .45;
        host.emit('emergency:siren', { id: carId, pose: vehicles.target, role });
      }
      if (!call) {
        after -= dt;
        if (after > 0) return `${names[role]} · Next level shortly`;
        if (now >= retryAt) openCall();
        if (!call) return `${names[role]} · Waiting for a call`;
      }
      const kind = runner.objective.type;
      let failed;
      if (kind === 'pickup' && !ready) failed = pickup(dt, car);
      if (kind === 'hospital') failed = deliver(car);
      if (kind === 'approach' && flatDistance(vehicles.target, call) < 30) {
        ready = Boolean(combat.firePoint(targetCar)) || vehicles.igniteJobCar(targetCar);
        if (!ready) failed = 'The target vehicle is unavailable.';
      }
      if (kind === 'fire') failed = fightFire(dt, car, now, quality);
      runner.step(dt, failed);
      const state = runner.state();
      if (state.status === 'failed') { cancel(failed ?? 'Emergency shift timed out'); return ''; }
      if (!call) { clearWater(); return ''; }
      const status = ({
        pickup: work > 0 ? 'Loading the patient' : 'Stop by the patient',
        hospital: 'Stop at the hospital drop-off',
        approach: 'Reach the reported vehicle',
        fire: work > 0 ? 'Water on the fire' : 'Stop near the fire to spray',
      })[runner.objective.type];
      return `${names[role]} ${level + 1} · ${status} · ${Math.ceil(state.timeLimit - state.elapsed)} s`;
    },
    inspect: () => ({ role, carId, level, call, rider, hospital, targetCar, spraying: water,
      objective: runner.objective?.type, state: runner.state(), sites }),
    dispose() { cancel(); runner.dispose(); visuals.dispose(); },
  };
}
