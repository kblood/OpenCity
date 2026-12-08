import { booleanState, jsonState, stateId } from '../host/state.js';
import { finite, positive, unit, vector } from '../host/system.js';
import { ASTER_DYNAMICS, dynamicsTuning } from './dynamics-tuning.js';
import { CLASS_PART_KINDS, CLASS_PART_SIDES, PART_META_KEYS, SEAT_META_KEYS, describeSchema3Errors, validateSchema3Structure } from './schema3.js';

const ASTER_ID = 'aster_sedan';
const OPEN_RATE = 1.4;
const PART_KINDS = ['door', 'hood', 'trunk', 'hatch', 'tailgate', 'fuel_flap'];
const LOAD_KINDS = ['trunk', 'hatch', 'tailgate'];
const SIDES = ['left', 'right', 'rear', 'front', null];
const FRONT_DOORS = ['door_fl', 'door_fr'];
const DOORS = [...FRONT_DOORS, 'door_rl', 'door_rr'];
const SEAT_SCHEMA = 'gamesystems.vehicle-seats.v1';
const legacyParts = {
  door_fl: { node: 'Door_FL', axis: [0, 1, 0], angle: 1.18 },
  door_fr: { node: 'Door_FR', axis: [0, 1, 0], angle: -1.18 },
  door_rl: { node: 'Door_RL', axis: [0, 1, 0], angle: 1.18 },
  door_rr: { node: 'Door_RR', axis: [0, 1, 0], angle: -1.18 },
  hood: { node: 'Hood', axis: [1, 0, 0], angle: -1.10 },
  trunk: { node: 'Trunk', axis: [1, 0, 0], angle: 1.18 },
  fuel_flap: { node: 'FuelFlap', axis: [0, 1, 0], angle: -1.40 },
};
const asterPartSides = ['left', 'right', 'left', 'right', 'front', 'rear', 'right'];

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export const VEHICLE_PARTS = freeze(legacyParts);

function record(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${label} must be an object`);
  return value;
}

function readJson(value) {
  return jsonState(typeof value === 'string' ? JSON.parse(value) : value);
}

function modelId(value, label) {
  stateId(value, label);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(value)) throw new RangeError(`Invalid ${label}: ${value}`);
  return value;
}

export function vehicleBox(value, label) {
  const size = vector(value, label);
  size.forEach(axis => positive(axis, label));
  return size;
}

function partDefinition(raw, id, legacy, side, schema = 2) {
  record(raw, id);
  const kind = legacy ? (DOORS.includes(id) ? 'door' : id) : raw.kind;
  side = legacy ? side : raw.side;
  if (!(PART_KINDS.includes(kind) || schema === 3 && CLASS_PART_KINDS.includes(kind)) || !(SIDES.includes(side) || schema === 3 && CLASS_PART_SIDES.includes(side)))
    throw new RangeError(`Invalid kind or side for vehicle part ${id}`);
  if (legacy && (raw.node !== legacy.node || raw.openAngleRad !== legacy.angle ||
      raw.axis?.length !== 3 || legacy.axis.some((axis, i) => axis !== raw.axis[i]))) {
    throw new Error(`Invalid Aster part ${id}`);
  }
  // Schema 3 parts may leave the pivot out: the platform's hard points place it (a consumer resolves it from `platform`).
  const pivot = raw.pivot === undefined && (legacy || schema === 3) ? undefined : vector(raw.pivot, `${id}.pivot`);
  const openSeconds = raw.openSeconds === undefined || legacy ? 1 / OPEN_RATE : positive(raw.openSeconds, `${id}.openSeconds`);
  const openRate = raw.openSeconds === undefined || legacy ? OPEN_RATE : finite(1 / openSeconds, `${id}.openRate`);
  const lockable = raw.lockable === undefined || legacy ? true : booleanState(raw.lockable, `${id}.lockable`);
  return {
    node: stateId(raw.node, `${id}.node`), kind, side,
    ...(pivot ? { pivot } : {}),
    // Schema 3 parts that never open (a mirror, a fixed pane, a frame) may leave the axis and angle out.
    axis: raw.axis === undefined && schema === 3 ? [0, 1, 0] : unit(raw.axis),
    openAngleRad: raw.openAngleRad === undefined && schema === 3 ? 0 : finite(raw.openAngleRad, `${id}.openAngleRad`),
    openSeconds, openRate,
    lockable,
    ...(raw.slide === undefined || legacy ? {} : { slide: vector(raw.slide, `${id}.slide`) }),
    // Schema 3 part metadata (slot, joint, massKg, attach, zone, deform, glass, component, material, repair, collider), unchanged.
    ...(schema === 3 ? Object.fromEntries(PART_META_KEYS.filter(key => raw[key] !== undefined).map(key => [key, jsonState(raw[key])])) : {}),
  };
}

function cargoDefinition(raw, parts) {
  record(raw, 'cargo');
  modelId(raw.part, 'cargo part id');
  if (!Object.hasOwn(parts, raw.part) || !LOAD_KINDS.includes(parts[raw.part].kind)) throw new Error('Cargo requires a rear load part');
  if (raw.node !== 'Cargo') throw new Error('Schema 2 cargo node must be Cargo');
  const sizeM = vehicleBox(raw.sizeM, 'cargo.sizeM');
  const maxItemM = vehicleBox(raw.maxItemM, 'cargo.maxItemM');
  const accessFraction = positive(raw.accessFraction, 'cargo.accessFraction');
  if (accessFraction > 1) throw new RangeError('Cargo access fraction must be within (0, 1]');
  return { node: raw.node, part: raw.part, sizeM, maxItemM, accessFraction,
    offsetM: vector(raw.offsetM, 'cargo.offsetM'), capacityL: positive(raw.capacityL, 'cargo.capacityL') };
}

// The Aster has a lined luggage well, with no Cargo marker in its original GLBs.
const ASTER_CARGO = freeze({ node: null, part: 'trunk', offsetM: [0, 0.635, -1.71],
  sizeM: [1.35, 0.31, 0.77], maxItemM: [1.35, 0.31, 0.77], capacityL: 300, accessFraction: 0.6 });

export function vehicleSeatLayout(layout, parts, { requireDoor = true, classSeats = false } = {}) {
  if (layout == null) return null;
  layout = readJson(layout);
  if (layout.schema !== SEAT_SCHEMA || !Array.isArray(layout.seats)) throw new TypeError('Invalid vehicle seat layout');
  const byId = new Map(), frontByDoor = new Map();
  const twoDoors = !DOORS.slice(2).some(door => Object.hasOwn(parts, door));
  for (const raw of layout.seats) {
    const id = stateId(raw?.id, 'seat id');
    // A seat of a class without doors (a bike, a boat) has none; the door checks apply to the seats that name one.
    const hasDoor = requireDoor || raw.door !== undefined;
    if (hasDoor) stateId(raw.door, 'seat door');
    if (byId.has(id) || hasDoor && (!Object.hasOwn(parts, raw.door) || !(parts[raw.door].kind === 'door' || classSeats && parts[raw.door].kind === 'cab_door')))
      throw new Error('Duplicate seat or unknown seat door');
    const entry = vector(raw.entry, 'door entry'), exit = vector(raw.exit, 'door exit');
    // A bike or a boat is boarded where it stands: only a car's doors need separate entry and exit anchors.
    if (!classSeats && Math.hypot(entry[0] - exit[0], entry[2] - exit[2]) < 0.05) throw new RangeError('Entry and exit anchors must be separated');
    const q = raw.quaternion;
    if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite) || Math.abs(Math.hypot(...q) - 1) > 1e-5)
      throw new TypeError('Expected a unit seat quaternion [x, y, z, w]');
    const fold = raw.requiresFrontSeatFolded === undefined ? false : booleanState(raw.requiresFrontSeatFolded, 'requiresFrontSeatFolded');
    const seat = { id, ...(hasDoor ? { door: raw.door } : {}), position: vector(raw.position, 'seat position'), quaternion: q, entry, exit };
    if (fold) seat.requiresFrontSeatFolded = true;
    // Schema 3 seat metadata (pose, hPoint, mountSide, ik, helmet, ejectable, carjack), unchanged.
    for (const key of SEAT_META_KEYS) if (raw[key] !== undefined) seat[key] = jsonState(raw[key]);
    byId.set(id, seat);
    if (!fold && FRONT_DOORS.includes(seat.door)) {
      if (twoDoors && frontByDoor.has(seat.door)) throw new Error(`Seats sharing ${seat.door} require a front-seat fold flag`);
      frontByDoor.set(seat.door, seat);
    }
  }
  for (const seat of byId.values()) {
    if (!seat.requiresFrontSeatFolded) continue;
    const front = frontByDoor.get(seat.door);
    if (!front || front.position[2] <= seat.position[2]) throw new Error(`Seat ${seat.id} requires a front seat at door ${seat.door}`);
  }
  return { schema: SEAT_SCHEMA, seats: [...byId.values()] };
}

function resources(raw, schema) {
  const fuel = raw.fuel === undefined ? {} : record(raw.fuel, 'fuel');
  const battery = raw.battery === undefined ? {} : record(raw.battery, 'battery');
  const capacityL = positive(fuel.capacityL ?? 52, 'fuel.capacityL');
  const kind = stateId(fuel.kind ?? 'petrol', 'fuel.kind');
  const amountL = positive(fuel.amountL ?? Math.min(28, capacityL), 'fuel.amountL', true);
  const capacityWh = positive(battery.capacityWh ?? 720, 'battery.capacityWh');
  const energyWh = positive(battery.energyWh ?? Math.min(540, capacityWh), 'battery.energyWh', true);
  const voltage = positive(battery.voltage ?? 12.6, 'battery.voltage');
  if (amountL > capacityL || energyWh > capacityWh) throw new RangeError('Vehicle resources exceed their capacities');
  if (schema === 1 && (capacityL !== 52 || kind !== 'petrol' || amountL !== 28 ||
      capacityWh !== 720 || energyWh !== 540 || voltage !== 12.6)) throw new Error('Aster resource defaults differ');
  return { fuel: { capacityL, amountL, kind }, battery: { capacityWh, energyWh, voltage } };
}

const validated = new WeakSet();

/**
 * Loads and validates a vehicle definition (schema 1, 2 or 3) and its seat layout into the frozen definition the core and the
 * visual binding use. Schema 3 is a superset of 2: it adds `class`, `platform` and per-part metadata (schema3.js). A car at schema 3
 * obeys every schema 2 rule; another class skips the car body rules (doors, bonnet, load opening) and its dynamics block is kept
 * as authored for that class's model to read.
 *
 * @param options.validateSchema3 `(raw) => { ok, errors: [{ path, message }] }` run on a schema 3 file after the loader's own
 *   checks; pass vehicle-spec's `validateVehicleDefinition` to enforce its JSON Schemas.
 */
export function loadVehicleDefinition(json, seatsJson, options = {}) {
  const raw = record(readJson(json), 'vehicle definition');
  const { schema } = raw;
  if (schema !== 1 && schema !== 2 && schema !== 3) throw new RangeError(`Unknown vehicle schema: ${schema}`);
  if (schema === 3) {
    for (const validate of [validateSchema3Structure, options.validateSchema3]) {
      const result = validate?.(raw);
      if (result && !result.ok) throw new RangeError(`Invalid schema 3 vehicle definition: ${describeSchema3Errors(result.errors ?? [])}`);
    }
  }
  const vehicleClass = schema === 3 ? raw.class ?? 'car' : 'car';
  const isCar = vehicleClass === 'car';
  const id = modelId(raw.id ?? raw.asset, 'vehicle definition id');
  if (raw.asset !== undefined && raw.asset !== id) throw new Error('Vehicle asset and definition id differ');
  if (schema === 1 && id !== ASTER_ID) throw new Error('Schema 1 requires the Aster sedan');
  const authored = record(raw.parts, 'vehicle parts');
  const keys = schema === 1 ? Object.keys(VEHICLE_PARTS) : Object.keys(authored);
  if (Object.keys(authored).length !== keys.length) throw new Error('Invalid Aster panel count');
  const parts = Object.fromEntries(keys.map((key, index) => {
    modelId(key, 'part id');
    return [key, partDefinition(authored[key], key, schema === 1 && VEHICLE_PARTS[key], asterPartSides[index], schema)];
  }));
  if (new Set(Object.values(parts).map(part => part.node)).size !== keys.length) throw new Error('Vehicle part nodes must be unique');
  const byKind = kind => keys.filter(key => parts[key].kind === kind);
  const doors = byKind('door'), flaps = byKind('fuel_flap');
  if (isCar) {
    if (![2, 4].includes(doors.length) || !DOORS.slice(0, doors.length).every(door => doors.includes(door)))
      throw new Error('Vehicle requires front doors and an optional pair of rear doors');
    if (keys.filter(key => LOAD_KINDS.includes(parts[key].kind)).length !== 1 || byKind('hood').length !== 1 || flaps.length > 1)
      throw new Error('Vehicle requires one hood and one rear load opening, with at most one fuel flap');
  } else if (flaps.length > 1) throw new Error('Vehicle allows at most one fuel flap');

  const dynamics = schema === 1 ? ASTER_DYNAMICS : isCar ? dynamicsTuning(record(raw.dynamics, 'vehicle dynamics'))
    : raw.dynamics === undefined ? null : readJson(raw.dynamics);
  for (const [key, axis] of [['forward', [0, 0, 1]], ['up', [0, 1, 0]]]) {
    if (raw[key] !== undefined && vector(raw[key], key).some((value, i) => value !== axis[i]))
      throw new Error(`Invalid vehicle ${key} axis`);
  }
  if (isCar && ((raw.wheelbaseM !== undefined && Math.abs(finite(raw.wheelbaseM) - dynamics.wheelbaseM) > 1e-6) ||
      (raw.wheelRadiusM !== undefined && Math.abs(finite(raw.wheelRadiusM) - dynamics.radiusM) > 1e-6)))
    throw new Error('Vehicle wheel dimensions differ from dynamics tuning');
  const dimensionsM = raw.dimensionsM === undefined ? undefined : vehicleBox(raw.dimensionsM, 'dimensionsM');
  const seats = vehicleSeatLayout(seatsJson ?? raw.seats, parts, { requireDoor: isCar, classSeats: schema === 3 });
  const cargo = schema === 1 ? ASTER_CARGO : (schema === 3 || !isCar) && raw.cargo === undefined ? null : cargoDefinition(raw.cargo, parts);
  const definition = freeze({ schema, class: vehicleClass, id, asset: id, parts, dynamics, seats, fuelFlap: flaps[0] ?? null,
    ...(dimensionsM ? { dimensionsM } : {}),
    ...(schema === 3 && raw.platform !== undefined ? { platform: raw.platform } : {}),
    ...(schema === 3 && raw.description !== undefined ? { description: raw.description } : {}),
    ...resources(raw, schema), cargo });
  validated.add(definition);
  return definition;
}

export const ASTER_VEHICLE_DEFINITION = loadVehicleDefinition({
  schema: 1, asset: ASTER_ID, dimensionsM: [2.28, 1.56, 4.82],
  parts: Object.fromEntries(Object.entries(VEHICLE_PARTS).map(([id, part]) =>
    [id, { node: part.node, axis: part.axis, openAngleRad: part.angle }])),
});

export function vehicleDefinition(value = ASTER_VEHICLE_DEFINITION, seatsJson) {
  if (validated.has(value)) {
    if (seatsJson === undefined) return value;
    const definition = freeze({ ...value, seats: vehicleSeatLayout(seatsJson, value.parts) });
    validated.add(definition);
    return definition;
  }
  return loadVehicleDefinition(value, seatsJson);
}
