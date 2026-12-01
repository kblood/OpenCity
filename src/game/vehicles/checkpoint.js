import { createCheckpointSystem } from '../../vendor/extensions/checkpoint/index.js';

const triple = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

export function createDrivingCheckpoint({ seed, core, dynamics, player, interaction, cars, restored }) {
  const checkpoint = createCheckpointSystem({ sceneId: `opencity-${seed}-p2` });
  const key = `opencity:quicksave:${seed}`;
  const ids = new Set(cars.map(car => car.id));
  const validDoor = item => ids.has(item?.id) && /^door_(fl|fr|rl|rr)$/.test(item.door) &&
    Number.isFinite(item.remaining) && item.remaining >= -1 && item.remaining <= 1;
  checkpoint.register('driving', {
    capture() {
      return { core: core.capture(), dynamics: dynamics.capture(), pose: player.getPose(), interaction: interaction.capture() };
    },
    prepareRestore(saved) {
      const { pose, interaction: state } = saved;
      if (!triple(pose?.position) || !triple(pose.velocity) || ![pose.yaw, pose.cameraYaw, pose.pitch].every(Number.isFinite)) {
        throw new Error('Invalid player pose');
      }
      if (!state || (state.occupied !== null && !validDoor(state.occupied)) ||
          !Array.isArray(state.doors) || !state.doors.every(validDoor) ||
          (state.protection !== null && (!ids.has(state.protection?.id) ||
            !(state.protection.remaining > 0 && state.protection.remaining <= 0.65)))) {
        throw new Error('Invalid vehicle interaction');
      }
      const corePlan = core.prepareRestore(saved.core);
      const drivePlan = dynamics.prepareRestore(saved.dynamics);
      for (const id of ids) {
        const occupants = drivePlan.state(id).occupants;
        const expected = state.occupied?.id === id;
        if (occupants.length !== Number(expected) || (expected && (occupants[0][0] !== 'driver' || occupants[0][1] !== 'player'))) {
          throw new Error('Saved player and vehicle seats disagree');
        }
      }
      return {
        commit() {
          corePlan.commit();
          drivePlan.commit();
          interaction.restore(state);
          player.setSeated(Boolean(interaction.id));
          player.restorePose(pose);
          restored();
        },
        notify() { corePlan.notify(); drivePlan.notify(); },
      };
    },
  });
  return {
    save() { localStorage.setItem(key, checkpoint.encode()); },
    load() {
      const saved = localStorage.getItem(key);
      if (saved === null) return false;
      checkpoint.restore(checkpoint.decode(saved));
      return true;
    },
    dispose: checkpoint.dispose,
  };
}
