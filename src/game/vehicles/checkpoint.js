import { createCheckpointSystem } from '../../vendor/extensions/checkpoint/index.js';

const triple = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

export function createDrivingCheckpoint({ seed, core, dynamics, player, interaction, cars, provision, restored }) {
  const checkpoint = createCheckpointSystem({ sceneId: `opencity-${seed}-p2` });
  const key = `opencity:quicksave:${seed}`;
  const parked = new Set(cars.map(car => car.id));
  checkpoint.register('driving', {
    capture() {
      const saved = new Map(cars.filter(car => !car.ambient || Object.values(car.state.tires).some(tire => tire.state !== 'intact'))
        .map(car => [car.id, car]));
      const carCore = core.capture(), carDynamics = dynamics.capture();
      carCore.vehicles = carCore.vehicles.filter(car => saved.has(car.id));
      for (const car of carCore.vehicles) if (saved.get(car.id).ambient) car.running = false;
      carDynamics.vehicles = carDynamics.vehicles.filter(car => saved.has(car.id));
      const adopted = [...saved.values()].filter(car => !parked.has(car.id)).map(({ id, paint }) => ({ id, paint }));
      return { core: carCore, dynamics: carDynamics, adopted, pose: player.getPose(), interaction: interaction.capture() };
    },
    prepareRestore(saved) {
      const { pose, interaction: state } = saved;
      const adopted = saved.adopted ?? [];
      if (!Array.isArray(adopted) || adopted.some(car => !/^traffic-\d+$/.test(car?.id) || !/^#[\da-f]{6}$/i.test(car.paint))) {
        throw new Error('Invalid saved traffic vehicle');
      }
      const ids = new Set([...parked, ...adopted.map(car => car.id)]);
      const validDoor = item => ids.has(item?.id) && /^door_(fl|fr|rl|rr)$/.test(item.door) &&
        Number.isFinite(item.remaining) && item.remaining >= -1 && item.remaining <= 1;
      if (ids.size !== parked.size + adopted.length || ![saved.core, saved.dynamics].every(data =>
        Array.isArray(data?.vehicles) && data.vehicles.length === ids.size && new Set(data.vehicles.map(car => car.id)).size === ids.size &&
        data.vehicles.every(car => ids.has(car.id)))) throw new Error('Saved driving vehicle topology differs');
      if (!triple(pose?.position) || !triple(pose.velocity) || ![pose.yaw, pose.cameraYaw, pose.pitch].every(Number.isFinite)) {
        throw new Error('Invalid player pose');
      }
      if (!state || (state.occupied !== null && !validDoor(state.occupied)) ||
          !Array.isArray(state.doors) || !state.doors.every(validDoor) ||
          (state.protection !== null && (!ids.has(state.protection?.id) ||
            !(state.protection.remaining > 0 && state.protection.remaining <= 0.65)))) {
        throw new Error('Invalid vehicle interaction');
      }
      for (const { id, occupants } of saved.dynamics.vehicles) {
        const expected = state.occupied?.id === id;
        if (!Array.isArray(occupants) || occupants.length !== Number(expected) ||
            (expected && (occupants[0][0] !== 'driver' || occupants[0][1] !== 'player'))) {
          throw new Error('Saved player and vehicle seats disagree');
        }
      }
      const rollback = [];
      let corePlan, drivePlan;
      try {
        for (const car of adopted) {
          const original = saved.core.vehicles.find(item => item.id === car.id);
          if (!triple(original.position) || !Number.isFinite(original.heading)) throw new Error('Invalid saved vehicle pose');
          const undo = provision({ ...car, position: original.position, yaw: original.heading });
          if (undo) rollback.push(undo);
        }
        const remainingCore = core.capture().vehicles.filter(car => !ids.has(car.id));
        const remainingDynamics = dynamics.capture().vehicles.filter(car => !ids.has(car.id));
        for (const car of remainingDynamics) car.occupants = car.occupants.filter(([, person]) => person !== 'player');
        corePlan = core.prepareRestore({ ...saved.core, vehicles: [...saved.core.vehicles, ...remainingCore] });
        drivePlan = dynamics.prepareRestore({ ...saved.dynamics, vehicles: [...saved.dynamics.vehicles, ...remainingDynamics] });
      } catch (error) {
        for (const undo of rollback.reverse()) undo();
        throw error;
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
