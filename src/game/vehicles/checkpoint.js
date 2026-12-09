import { STARTING_CASH } from '../economy/model.js';
import { restoreDamage } from '../../vendor/extensions/vehicle-damage/index.js';
import { RESPONSE_FUSE } from '../emergency/config.js';
import { createCheckpointSystem } from '../../vendor/extensions/checkpoint/index.js';
import { DEFAULT_MODEL, vehicleModel } from './catalog.js';
import { DAMAGE_LABELS, hasChassisDamage } from './damage.js';
import { EMPTY_PROGRESS } from '../activities/progress.js';
import { normalizeRetiredVehicles, portCoreRecord, portDynamicsRecord } from './legacy-models.js';

const triple = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

function prepareEngineStages(records, vehicles) {
  const stages = new Map();
  if (records === undefined) return stages;
  if (!Array.isArray(records) || records.length > vehicles.length) throw new Error('Invalid saved engine effects');
  const damageById = new Map(vehicles.map(({ id, damage }) => [id, damage]));
  for (const record of records) {
    const { id, stage, fuse, causedByPlayer } = record ?? {};
    const damage = damageById.get(id);
    if (!damage || stages.has(id) || !Object.hasOwn(DAMAGE_LABELS, stage) || stage === 'clean' ||
        (fuse !== undefined && ((stage !== 'fire' && stage !== 'wreck') || !Number.isFinite(fuse) || fuse < 0 || fuse > RESPONSE_FUSE)) ||
        (causedByPlayer !== undefined && (typeof causedByPlayer !== 'boolean' || fuse === undefined))) throw new Error('Invalid saved engine effects');
    try { restoreDamage({ damage, stage }); }
    catch (error) { throw new Error('Invalid saved engine effects', { cause: error }); }
    stages.set(id, { stage, fuse, causedByPlayer });
  }
  return stages;
}

export function createDrivingCheckpoint({ seed, core, dynamics, player, interaction, cars, retired = new Map(),
  inventory, economy, timeWeather, ownership, activities, fireFuses = () => undefined, provision, refreshed, restored, kerbSlots = false }) {
  const checkpoint = createCheckpointSystem({ sceneId: `opencity-${seed}-p2` });
  const key = `opencity:quicksave:${seed}`;
  // Without `kerbSlots` the parked cars are the ones present now; saves that list no parked set assume them all.
  const parked = new Map(cars.map(({ id, lane, slot }) => [id, { lane, slot }]));
  checkpoint.register('driving', {
    capture() {
      const saved = new Map(cars.filter(car => !car.ephemeral && !car.parkedSlot && (!car.lost || interaction.id === car.id) &&
        (!car.ambient || hasChassisDamage(car.state) || Object.values(car.state.tires).some(tire => tire.state !== 'intact')))
        .map(car => [car.id, car]));
      const carCore = core.capture(), carDynamics = dynamics.capture();
      carCore.vehicles = carCore.vehicles.filter(car => saved.has(car.id));
      for (const car of carCore.vehicles) if (saved.get(car.id).ambient) car.running = false;
      carDynamics.vehicles = carDynamics.vehicles.filter(car => saved.has(car.id));
      if (activities) for (const car of carDynamics.vehicles) {
        car.occupants = car.occupants.filter(([, person]) => person === 'player');
      }
      for (const car of retired.values()) {
        carCore.vehicles.push({ ...car.core, running: false });
        carDynamics.vehicles.push(car.dynamics);
      }
      const fuses = fireFuses();
      const engineEffects = [];
      for (const { id, state: { engineStage: stage } } of saved.values()) {
        if (stage === 'clean') continue;
        const activeFire = fuses?.get(id);
        engineEffects.push({ id, stage, ...(activeFire ?? {}) });
      }
      for (const { id, stage } of retired.values()) if (stage !== 'clean') engineEffects.push({ id, stage });
      // With kerb slots the parked set is explicit: kerb cars come and go (a thief drives one off, the city parks a fresh one).
      const slotted = kerbSlots ? [...saved.values()].filter(car => car.slot !== undefined && !car.ambient) : [];
      const known = kerbSlots ? new Set(slotted.map(car => car.id)) : parked;
      const adopted = [...saved.values(), ...retired.values()].filter(car => !known.has(car.id))
        .map(({ id, paint }) => ({ id, paint }));
      const owned = ownership?.get();
      const seating = interaction.capture();
      seating.doors = seating.doors.filter(door => saved.has(door.id));
      if (seating.protection && !saved.has(seating.protection.id)) seating.protection = null;
      return { ...(timeWeather ? { timeWeather: { hour: timeWeather.hour, weather: timeWeather.weather } } : {}), core: carCore, dynamics: carDynamics, adopted, engineEffects,
        ...(owned ? { owned } : {}),
        ...(kerbSlots ? { parked: slotted.map(({ id, slot, lane, paint }) => ({ id, slot, lane, paint })) } : {}), pose: player.getPose(), interaction: seating,
        ...(inventory() ? { inventory: inventory().capture() } : {}) };
    },
    prepareRestore(raw) {
      const { saved, retired } = normalizeRetiredVehicles(raw);
      const { pose, interaction: state } = saved;
      if (saved.timeWeather !== undefined && (!Number.isFinite(saved.timeWeather?.hour) ||
          !['auto', 'clear', 'cloudy', 'overcast', 'rain', 'storm', 'fog', 'snow'].includes(saved.timeWeather.weather))) throw new Error('Invalid saved city weather');
      const adopted = saved.adopted ?? [];
      if (!Array.isArray(adopted) || adopted.some(car => !/^(traffic|aster)-\d+$/.test(car?.id) || !/^#[\da-f]{6}$/i.test(car.paint))) {
        throw new Error('Invalid saved traffic vehicle');
      }
      const records = saved.parked;
      if (records !== undefined && (!Array.isArray(records) || records.some(car => !/^aster-\d+$/.test(car?.id) ||
          !Number.isInteger(car.slot) || car.slot < 0 || typeof car.lane !== 'string' || !/^#[\da-f]{6}$/i.test(car.paint)))) {
        throw new Error('Invalid saved parked vehicle');
      }
      const slotIds = records ? records.map(car => car.id) : [...parked.keys()];
      const meta = records ? new Map(records.map(car => [car.id, car])) : parked;
      const ids = new Set([...slotIds, ...adopted.map(car => car.id)]);
      if (ids.size !== slotIds.length + adopted.length || ![saved.core, saved.dynamics].every(data =>
        Array.isArray(data?.vehicles) && data.vehicles.length === ids.size && new Set(data.vehicles.map(car => car.id)).size === ids.size &&
        data.vehicles.every(car => ids.has(car.id)))) throw new Error('Saved driving vehicle topology differs');
      const stages = prepareEngineStages(saved.engineEffects, saved.dynamics.vehicles);
      if (saved.owned !== undefined && (!adopted.some(car => car.id === saved.owned) ||
          !(saved.dynamics.vehicles.find(car => car.id === saved.owned)?.damage?.health > 0) || stages.get(saved.owned)?.stage === 'wreck')) {
        throw new Error('Invalid saved owned vehicle');
      }
      const models = new Map(saved.core.vehicles.map(car => [car.id, vehicleModel(car.definitionId ?? DEFAULT_MODEL)]));
      const paints = new Map(adopted.map(car => [car.id, car.paint]));
      const validDoor = item => models.get(item?.id)?.doors.includes(item.door) &&
        Number.isFinite(item.remaining) && item.remaining >= -1 && item.remaining <= 1;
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
        const seat = state.occupied?.seat ?? models.get(id).driver.id;
        if (!Array.isArray(occupants) || occupants.length !== Number(expected) ||
            (expected && (occupants[0]?.[0] !== seat || occupants[0]?.[1] !== 'player' ||
              !models.get(id).seats.some(anchor => anchor.id === seat)))) {
          throw new Error('Saved player and vehicle seats disagree');
        }
      }
      const restoreInventory = saved.inventory === undefined ? null : inventory().prepareRestore(saved.inventory);
      const entries = saved.core.vehicles.map(({ id, position, heading }) => {
        if (!triple(position) || !Number.isFinite(heading)) throw new Error('Invalid saved vehicle pose');
        const { lane, slot, paint } = meta.get(id) ?? {};
        return { id, paint: paints.get(id) ?? paint, modelId: models.get(id).definition.id, position, yaw: heading, lane, slot };
      });
      let corePlan, drivePlan;
      return {
        commit() {
          // The coordinator prepares both the incoming and rollback snapshots.
          // Only the chosen commit may replace a car's model or add an adopted car.
          const beforeCore = core.capture(), beforeDynamics = dynamics.capture();
          const rollback = [];
          try {
            for (const entry of entries) {
              const undo = provision(entry);
              if (undo) rollback.push(undo);
            }
            const remainingCore = beforeCore.vehicles.filter(car => !ids.has(car.id));
            const remainingDynamics = beforeDynamics.vehicles.filter(car => !ids.has(car.id))
              .map(car => ({ ...car, occupants: car.occupants.filter(([, person]) => person !== 'player') }));
            let incomingCore = saved.core.vehicles, incomingDynamics = saved.dynamics.vehicles;
            if (retired.size) {
              // Cars of a retired model were just provisioned as the default model: carry their saved state onto those.
              const freshCore = new Map(core.capture().vehicles.map(car => [car.id, car]));
              const freshDynamics = new Map(dynamics.capture().vehicles.map(car => [car.id, car]));
              incomingCore = incomingCore.map(car => retired.has(car.id) ? portCoreRecord(car, freshCore.get(car.id)) : car);
              incomingDynamics = incomingDynamics.map(car => retired.has(car.id) ? portDynamicsRecord(car, freshDynamics.get(car.id)) : car);
            }
            corePlan = core.prepareRestore({ ...saved.core, vehicles: [...incomingCore, ...remainingCore] });
            drivePlan = dynamics.prepareRestore({ ...saved.dynamics, vehicles: [...incomingDynamics, ...remainingDynamics] });
            for (const id of ids) {
              const mass = corePlan.state(id).cargo.reduce((sum, item) => sum + item.massKg, 0);
              if (Math.abs(mass - (drivePlan.state(id).cargoMassKg ?? 0)) > 1e-8) throw new Error('Saved cargo mass differs');
            }
            corePlan.commit();
            drivePlan.commit();
          } catch (error) {
            for (const undo of rollback.reverse()) undo();
            core.prepareRestore(beforeCore).commit();
            dynamics.prepareRestore(beforeDynamics).commit();
            refreshed();
            throw error;
          }
          restoreInventory?.();
          interaction.restore(state);
          player.setSeated(Boolean(interaction.id));
          player.restorePose(pose);
          refreshed(stages);
          ownership?.set(saved.owned);
          if (timeWeather && saved.timeWeather) {
            timeWeather.setHour(saved.timeWeather.hour);
            timeWeather.setWeather(saved.timeWeather.weather, { immediate: true });
          }
        },
        notify() {
          try {
            corePlan.notify();
            drivePlan.notify();
          } finally {
            restored(ids, stages, new Map([...meta].map(([id, { lane, slot }]) => [id, { lane, slot }])));
          }
        },
      };
    },
  });
  if (economy) checkpoint.register('economy', economy);
  if (activities) checkpoint.register('activities', activities);
  const extras = new Map(); // later providers (B9 buildings): saves made before they existed restore them to `empty`
  function restore(snapshot) {
    if (economy && snapshot?.state && Object.keys(snapshot.state).length === 1 && Object.hasOwn(snapshot.state, 'driving')) {
      snapshot = { ...snapshot, state: { ...snapshot.state, economy: { version: 1, cash: STARTING_CASH } } };
    }
    if (activities && snapshot?.state && !Object.hasOwn(snapshot.state, 'activities')) {
      snapshot = { ...snapshot, state: { ...snapshot.state, activities: EMPTY_PROGRESS } };
    }
    for (const [name, empty] of extras) {
      if (snapshot?.state && !Object.hasOwn(snapshot.state, name)) snapshot = { ...snapshot, state: { ...snapshot.state, [name]: empty } };
    }
    checkpoint.restore(snapshot);
  }
  return {
    capture: checkpoint.capture,
    restore,
    /** Adds a provider after the driving ones (it commits after them). Older saves give it `empty`. */
    register(name, provider, empty = null) {
      checkpoint.register(name, provider);
      extras.set(name, empty);
    },
    save() { localStorage.setItem(key, checkpoint.encode()); },
    load() {
      const saved = localStorage.getItem(key);
      if (saved === null) return false;
      if (saved.length > 2 * 1024 * 1024) throw new RangeError('Checkpoint text exceeds budget');
      restore(JSON.parse(saved));
      return true;
    },
    dispose: checkpoint.dispose,
  };
}
