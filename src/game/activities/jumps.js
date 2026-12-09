import { upY } from '../vehicles/interaction.js';
import { rampProgress } from './courses.js';
import { nearbyIndex } from './progress.js';

const cinematic = { boom: 1.19, lift: .54 };
const radius = 9;
const reward = 95;

export function createStuntJumps({ courses, progress, wallet, mark, report }) {
  const nearby = nearbyIndex(courses);
  let jump, cueUntil = 0;
  return {
    tick(now, car) {
      if (!car || car.destroyed || car.engineFire || jump && jump.car !== car.id) {
        jump = undefined;
        return;
      }
      if (!jump) {
        if (car.speed < 11 || upY(car) < .7) return;
        nearby(car.position[0], car.position[2], radius, ramp => {
          const { along, side } = rampProgress(ramp, car.position);
          const forwardSpeed = car.linear[0] * ramp.forward.x + car.linear[2] * ramp.forward.z;
          if (along < -ramp.length / 2 - 2 || along > ramp.length / 2 ||
              side > ramp.width / 2 - .35 || forwardSpeed < 11) return;
          jump = { ramp, car: car.id, start: now, peak: car.position[1], airborne: 0 };
        });
        if (!jump) return;
      }
      const { ramp, start } = jump;
      const { along, side } = rampProgress(ramp, car.position);
      if (now - start > 2400 || side > 4.5 || along < -ramp.length / 2 - 3) { jump = undefined; return; }
      const y = car.position[1];
      jump.peak = Math.max(jump.peak, y);
      const grounded = car.wheels.reduce((count, wheel) => count + Number(wheel.grounded), 0);
      if (!jump.airborne && grounded === 0 && y > .7 && along >= ramp.length / 2 - .4 && car.linear[1] > .3) {
        jump.airborne = now;
        cueUntil = now + 800;
      }
      if (!jump.airborne || grounded < 2 || y > .6) return;
      if (!progress.has('jumps', ramp.id)) {
        if (now - jump.airborne >= 160 && along > ramp.length / 2 + 4 && jump.peak > 1.18 && upY(car) >= .78) {
          progress.complete('jumps', ramp.id);
          progress.add('jumps');
          wallet.credit(reward);
          mark(ramp.id, ramp, 'jump-done');
          report(`${ramp.name} · Clean landing · $${reward} · ${progress.count('jumps')}/${courses.length}`);
        } else {
          report(`${ramp.name} · Land upright beyond the ramp`);
        }
      }
      jump = undefined;
    },
    cue(now, tier) { return tier >= 2 && now < cueUntil ? cinematic : null; },
    reset() { jump = undefined; cueUntil = 0; },
    inspect: () => ({ spot: jump?.ramp.id, peak: jump?.peak, airborne: Boolean(jump?.airborne), cueUntil }),
  };
}
