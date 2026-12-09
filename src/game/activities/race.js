import { createMissionRunner } from '../missions/runner.js';
import { stopped, upY } from '../vehicles/interaction.js';

function project(course, point) {
  const x = point.x - course.grid.x, z = point.z - course.grid.z;
  return { along: x * course.forward.x + z * course.forward.z,
    side: Math.abs(x * course.forward.z - z * course.forward.x) };
}

export function createStreetRaces({ courses, vehicles, life, wallet, progress, mark, visuals, report, key }) {
  let race, drivers, carId, countdown, elapsed, gate, crossed, previous, rank, playerFinish;
  const runner = createMissionRunner({
    world: () => crossed,
    evaluate: (_objective, clear) => clear,
    enter(_objective, index) {
      gate = index;
      crossed = false;
      visuals.setRace(race, race.gates[gate]);
      mark('checkpoint', race.gates[gate], 'race-gate');
    },
    finish() {
      const title = race.name;
      const place = 1 + drivers.filter(driver => driver.finish < playerFinish).length;
      if (place === 1) {
        wallet.credit(race.prize);
        progress.add('wins');
        progress.complete('races', race.id);
        report(`${title} · 1st place · $${race.prize} · Return to the grid to race again`);
      } else {
        report(`${title} · Place ${place}/${drivers.length + 1} · Return to the grid to restart`);
      }
      cancel();
    },
  });

  function start(course, car) {
    if (!car || !stopped(car) || upY(car) < .75 || Math.cos(vehicles.heading - course.yaw) < .91) {
      report('Stop on the grid facing along the route.');
      return;
    }
    if (wallet.cash < course.fee) { report(`Entry costs $${course.fee}.`); return; }
    const entrants = life.spawnRaceDrivers(course);
    if (!entrants.length) { report('Grid blocked. Wait for traffic to clear.'); return; }
    wallet.spend(course.fee);
    race = course;
    drivers = entrants.map(id => ({ id, gate: 0, finish: Infinity, along: -Infinity }));
    carId = car.id;
    elapsed = 0;
    countdown = 3;
    rank = 1;
    previous = project(race, vehicles.target).along;
    playerFinish = Infinity;
    vehicles.holdActivityStart(true);
    runner.start({ objectives: race.gates.map(() => ({ type: 'gate' })) });
  }

  function cancel(message) {
    if (!race) return;
    life.removeRaceDrivers(drivers.map(driver => driver.id));
    vehicles.holdActivityStart(false);
    visuals.setRace(null);
    mark('checkpoint', null);
    runner.cancel();
    race = drivers = carId = undefined;
    if (message) report(message);
  }

  function atGrid(position) {
    return courses.find(course => {
      const { along, side } = project(course, position);
      return Math.abs(along) < 3.3 && side < 1;
    });
  }

  return {
    get active() { return Boolean(race); },
    prompt(position, car) {
      const course = atGrid(position);
      if (!course) return '';
      return car ? `${key()} · Start race · ${course.name} · $${course.fee} entry · $${course.prize} first prize`
        : `${course.name} · Bring a car to the grid`;
    },
    action(car) {
      if (race) {
        const title = race.name;
        cancel(`${title} abandoned · Return to the grid to restart`);
        return true;
      }
      const course = atGrid(vehicles.target);
      if (!course) return false;
      start(course, car);
      return true;
    },
    tick(dt, car) {
      if (!race) return '';
      if (car?.id !== carId || car.destroyed || car.engineFire) {
        cancel('Race abandoned · Return to the grid to restart');
        return '';
      }
      if (countdown > 0) {
        countdown = Math.max(0, countdown - dt);
        if (!countdown) {
          life.startRaceDrivers(drivers.map(driver => driver.id));
          vehicles.holdActivityStart(false);
        }
        return `${race.name} · ${Math.ceil(countdown) || 'GO'}`;
      }
      elapsed += dt;
      const { along, side } = project(race, vehicles.target);
      for (const driver of drivers) {
        const position = life.raceDriver(driver.id);
        if (!position || driver.finish !== Infinity) continue;
        const rival = project(race, position);
        const next = project(race, race.gates[driver.gate]).along;
        if (driver.along < next && rival.along >= next && rival.side <= 6.2) {
          driver.gate++;
          if (driver.gate === race.gates.length) driver.finish = elapsed;
        }
        driver.along = rival.along;
      }
      rank = 1 + drivers.filter(driver => driver.gate > gate || driver.gate === gate && driver.along > along + 1).length;
      const target = project(race, race.gates[gate]).along;
      if (!crossed && along >= target && previous < target && side < 4.65 && car.position[1] < 2.5) {
        crossed = true;
        if (gate === race.gates.length - 1) playerFinish = elapsed;
      }
      if (elapsed > 120 || along > target + 48 && !crossed) {
        cancel(`${elapsed > 120 ? 'Race timed out' : 'Checkpoint missed'} · Return to the grid to restart`);
        return '';
      }
      previous = along;
      const count = drivers.length + 1;
      runner.step(dt);
      return race ? `${race.name} · Place ${rank}/${count} · Checkpoint ${gate + 1}/${race.gates.length}\n${key()} to leave race` : '';
    },
    cancel,
    inspect: () => ({ id: race?.id, gate, countdown, rank, opponents: drivers?.map(driver => driver.id),
      opponentPositions: drivers?.map(driver => life.raceDriver(driver.id)),
      elapsed, next: race?.gates[gate] }),
    dispose() { cancel(); runner.dispose(); },
  };
}
