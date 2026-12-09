import { DEFAULT_MODEL, isRetiredModel, vehicleModel } from './catalog.js';

// Saves made while a model was in the game name it (a pre-P5 car record names no model at all: that was the only one then,
// the Aster Sedan). The model is gone, so such a car comes back as the current default: same place, paint, paint damage,
// tyres, doors and fuel level, but the new body (its own mass, tank, panels and seats). Cargo left in a retired boot is not
// carried over, and a rear door of a retired car becomes the default model's front door (its rear seat folds out of it).
export const isRetiredRecord = car => car?.definitionId === undefined || isRetiredModel(car.definitionId);

const SAME = ['indicators', 'indicatorPhase', 'running', 'lights', 'electrics', 'speed', 'rpm', 'position', 'heading', 'distanceM',
  'wheelAngle', 'controls', 'lastStop', 'consumedL', 'spilledL', 'drawnWh', 'chargedWh'];
const DYNAMIC = ['damage', 'tires', 'occupants', 'gear', 'rpm', 'steerRad', 'treadSpeed', 'minimalYawRate', 'minimalRideM', 'coreMotion'];
const RENAMED_PARTS = { hatch: 'trunk' };

const pick = (from, keys) => Object.fromEntries(keys.filter(key => from?.[key] !== undefined).map(key => [key, from[key]]));
const fraction = (amount, capacity) => (capacity > 0 ? Math.min(1, Math.max(0, amount / capacity)) : 0);

/** The retired cars of a driving save, and a copy of the save the current catalog can validate. */
export function normalizeRetiredVehicles(saved) {
  const retired = new Set((saved?.core?.vehicles ?? []).filter(isRetiredRecord).map(car => car.id));
  if (!retired.size) return { saved, retired };
  const model = vehicleModel(DEFAULT_MODEL);
  const rename = car => (retired.has(car.id) ? { ...car, definitionId: DEFAULT_MODEL } : car);
  const state = saved.interaction;
  const interaction = !state ? state : {
    ...state,
    occupied: state.occupied && retired.has(state.occupied.id) && !model.doors.includes(state.occupied.door)
      ? { ...state.occupied, door: model.seats.find(seat => seat.id === state.occupied.seat)?.door ?? model.driver.door } : state.occupied,
    doors: Array.isArray(state.doors) ? state.doors.filter(item => !retired.has(item?.id) || model.doors.includes(item.door)) : state.doors,
  };
  return { retired, saved: { ...saved, core: { ...saved.core, vehicles: saved.core.vehicles.map(rename) },
    dynamics: { ...saved.dynamics, vehicles: saved.dynamics.vehicles.map(rename) }, interaction } };
}

/** A retired car's saved core record carried onto a freshly provisioned default-model record (its own panels, tank and settings). */
export function portCoreRecord(saved, fresh) {
  const parts = Object.fromEntries(Object.entries(fresh.parts).map(([name, part]) => {
    const old = saved.parts?.[name] ?? saved.parts?.[RENAMED_PARTS[name]];
    return [name, old ? { ...old, locked: saved.parts?.[name] ? old.locked : false } : part];
  }));
  const port = {};
  if (saved.owned && fresh.owned) {
    const fuel = { ...fresh.fuel, amountL: fraction(saved.fuel.amountL, saved.fuel.capacityL) * fresh.fuel.capacityL };
    const power = { ...fresh.power, energyWh: fraction(saved.power.energyWh, saved.power.capacityWh) * fresh.power.capacityWh };
    Object.assign(port, { fuel, power, resources: { fuel: { ...fresh.resources.fuel, amountL: fuel.amountL },
      power: { ...fresh.resources.power, energyWh: power.energyWh } } });
  }
  return { ...fresh, ...pick(saved, SAME), id: saved.id, parts, ...port };
}

/** The same for the dynamics record: the pose, damage, tyres and occupants stay; the chassis comes from the new model. */
export function portDynamicsRecord(saved, fresh) {
  const motion = { ...saved.motion };
  const lift = (fresh.tuning?.chassisOffsetM?.[1] ?? 0) - (saved.tuning?.chassisOffsetM?.[1] ?? fresh.tuning?.chassisOffsetM?.[1] ?? 0);
  if (Array.isArray(motion.position)) motion.position = [motion.position[0], motion.position[1] + lift, motion.position[2]];
  return { ...fresh, ...pick(saved, DYNAMIC), id: saved.id, motion };
}
