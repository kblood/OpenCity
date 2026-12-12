import { createMissionRunner } from '../missions/runner.js';
import { stopped, upY } from '../vehicles/interaction.js';
import { vehicleModel } from '../vehicles/catalog.js';
import { fareQuote } from './progress.js';

const separation = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const fromArray = ([x, y, z]) => ({ x, y, z });

/** The fare a cab at `position` heading `facing` is offered next: the nearest hail, a turn-around counting as 20 m (not `last`). */
export function nearestFare(fares, position, facing, last) {
  const score = item => separation(position, item.pickup) + 10 * (1 - Math.cos(facing - item.yaw));
  return fares.reduce((best, item) => item !== last && (!best || score(item) < score(best)) ? item : best, null);
}

export function createTaxiJob({ fares, vehicles, pedestrians, life, host, wallet, progress, guide, report, key }) {
  let carId, offer, lastOffer, rider, ready, streak = 0, after = 0, fareTime = 0;
  let dirty = false, attemptAfter = 0, approach = 0, exitBlocked = false;
  const reason = 'Fare cancelled';
  const runner = createMissionRunner({
    world: () => ready,
    evaluate: (_objective, complete) => complete,
    enter({ type }) {
      ready = false;
      if (type !== 'dropoff') return;
      fareTime = 0;
      dirty = false;
      exitBlocked = false;
      guide(offer.drop, 'taxi-drop');
    },
    finish() {
      const { total, tip, bonus } = fareQuote(separation(offer.pickup, offer.drop), fareTime, !dirty, ++streak);
      wallet.credit(total);
      progress.add('fares');
      report(`Fare ${streak} · $${total}${tip ? ` including $${tip} tip` : ''}${bonus ? ` · $${bonus} streak bonus` : ''}`);
      lastOffer = offer;
      guide(null);
      offer = undefined;
      after = 1.8;
    },
  });
  const unsubscribe = ['vehicle:damaged', 'vehicle:crumple', 'vehicle:tire-punctured', 'vehicle:tire-flat', 'vehicle:tire-rim'].map(event =>
    host.on(event, ({ id }) => { if (id === carId && runner.objective?.type === 'dropoff') dirty = true; }));

  function cancel(message) {
    if (!carId) return;
    if (rider) {
      const exit = vehicles.dropPassenger(carId, rider);
      if (exit) pedestrians.leaveRide(rider, exit, life.time);
      else {
        vehicles.dropPassenger(carId, rider, true);
        pedestrians.crime.release(rider);
      }
    }
    guide(null);
    runner.cancel();
    carId = offer = lastOffer = rider = undefined;
    streak = after = attemptAfter = 0;
    if (message) report(message);
  }

  function findFare() {
    const next = nearestFare(fares, vehicles.target, vehicles.heading, lastOffer);
    rider = pedestrians.crime.script([next.hailer.x, next.hailer.y, next.hailer.z], life.time, { role: 'fare', reach: .5 });
    if (!rider) { attemptAfter = life.time + 1; return; }
    offer = next;
    approach = 0;
    pedestrians.crime.hold(rider, true, 'hail');
    guide(offer.pickup, 'taxi-stop');
    runner.start({ objectives: [{ type: 'pickup', limit: 115 }, { type: 'dropoff', limit: 130 }] });
  }

  function pickup(car) {
    const person = pedestrians.crime.state(rider);
    if (!person?.alive) { cancel('The passenger is unavailable.'); return; }
    const entry = vehicles.passengerEntry(carId);
    const door = entry && fromArray(entry);
    const heading = vehicles.heading;
    if (!door || separation(vehicles.target, offer.pickup) > 5.2 || !stopped(car) ||
        Math.cos(heading - offer.yaw) < .75 || separation(door, offer.hailer) > 8.5) {
      approach = 0;
      pedestrians.crime.hold(rider, true, 'hail');
      return;
    }
    const [width, , length] = vehicleModel(car.modelId).definition.dimensionsM;
    const dx = Math.sin(heading), dz = Math.cos(heading);
    const forward = length / 2 + .65;
    const lateral = (approach === 0 ? -1 : 1) * (width / 2 + .55);
    // The curb is across the car from the passenger door. Walk around its nose.
    const at = approach < 2 ? {
      x: car.position[0] + dx * forward + dz * lateral,
      z: car.position[2] + dz * forward - dx * lateral,
    } : door;
    if (separation(at, person.position) > (approach < 2 ? .54 : .85)) {
      pedestrians.crime.walk(rider, at, 2.4);
      return;
    }
    if (approach < 2) { approach++; return; }
    const pose = vehicles.boardPassenger(carId, rider);
    if (!pose) return;
    ready = pedestrians.ride(rider, pose);
    if (!ready) cancel('The passenger could not board.');
  }

  return {
    get active() { return Boolean(carId); },
    toggle(car) {
      if (carId) { cancel('Taxi shift ended'); return; }
      if (!car || !vehicles.passengerEntry(car.id) || upY(car) < .75) {
        report('Use a car with a free front passenger seat.');
        return;
      }
      carId = car.id;
      report('Taxi shift started');
    },
    tick(dt, car) {
      if (!carId) return '';
      if (car?.id !== carId || car.destroyed || car.engineFire) { cancel(reason); return ''; }
      if (!offer) {
        after -= dt;
        if (after <= 0 && life.time >= attemptAfter) findFare();
        if (!offer) return 'Taxi · Waiting for a hail';
      }
      const pickupLeg = runner.objective.type === 'pickup';
      if (pickupLeg && !ready) pickup(car);
      else if (!pickupLeg && !ready) {
        fareTime += dt;
        const pose = vehicles.passengerPose(carId, rider);
        if (!pose || !pedestrians.ride(rider, pose)) { cancel(reason); return ''; }
        exitBlocked = false;
        if (separation(vehicles.target, offer.drop) <= 5 && stopped(car)) {
          const exit = vehicles.dropPassenger(carId, rider);
          if (exit) {
            pedestrians.leaveRide(rider, exit, life.time);
            rider = undefined;
            ready = true;
          } else exitBlocked = true;
        }
      }
      runner.step(dt);
      if (runner.state().status === 'failed') { cancel('The passenger ran out of time.'); return ''; }
      if (!offer) return '';
      const seconds = Math.ceil(runner.objective.limit - runner.state().elapsed);
      return runner.objective.type === 'pickup'
        ? `Taxi · Stop beside the hailing passenger · ${seconds}s\nShift + ${key()} ends the shift`
        :`Taxi · ${exitBlocked ? 'Leave room by the passenger door' : 'Stop at ' + offer.name} · ${seconds}s\nShift + ${key()} ends the shift`;
    },
    cancel,
    inspect: () => ({ active: Boolean(carId), rider, leg: runner.objective?.type,
      pickup: offer?.pickup, drop: offer?.drop, destination: offer?.name, streak }),
    dispose() { cancel(); runner.dispose(); for (const off of unsubscribe) off(); },
  };
}
