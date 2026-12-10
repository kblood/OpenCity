import { loadVehicleDefinition } from '../../vendor/extensions/vehicle/index.js';
import vireo from '../../vendor/vehicles/vireo_coupe.vehicle.json' with { type: 'json' };
import vireoSeats from '../../vendor/vehicles/vireo_coupe.seats.json' with { type: 'json' };
import mote from '../../vendor/vehicles/mote_hatch.vehicle.json' with { type: 'json' };
import moteSeats from '../../vendor/vehicles/mote_hatch.seats.json' with { type: 'json' };
import halden from '../../vendor/vehicles/halden_suv.vehicle.json' with { type: 'json' };
import haldenSeats from '../../vendor/vehicles/halden_suv.seats.json' with { type: 'json' };
import tolvan from '../../vendor/vehicles/tolvan_box.vehicle.json' with { type: 'json' };
import tolvanSeats from '../../vendor/vehicles/tolvan_box.seats.json' with { type: 'json' };
import skarv from '../../vendor/vehicles/skarv_gt.vehicle.json' with { type: 'json' };
import skarvSeats from '../../vendor/vehicles/skarv_gt.seats.json' with { type: 'json' };
import linden from '../../vendor/vehicles/linden_saloon.vehicle.json' with { type: 'json' };
import lindenSeats from '../../vendor/vehicles/linden_saloon.seats.json' with { type: 'json' };
import { cityBusVehicle } from '../../vendor/extensions/vehicle-render/index.js';
import { DEFAULT_TRAFFIC_PROFILE } from '../../systems/traffic/model.js';
import { SERVICES } from '../emergency/config.js';

export const DEFAULT_MODEL = 'mote_hatch';
const POLICE_MODEL = 'halden_suv';
const PAINT = ['#396c6b', '#a1493d', '#2d4664', '#b08b45', '#d2cec0', '#405643', '#514858', '#353a40'];
export const trafficPaint = actor => SERVICES[actor.role]?.paint ??
  (actor.role === 'civilian' ? PAINT[Math.floor(actor.paint * PAINT.length)] : '#27364f');
// The traffic paint roll that reproduces a parked car's paint, so a car taken from the kerb keeps its colour.
export const paintRoll = paint => PAINT.indexOf(paint) < 0 ? 0.5 : (PAINT.indexOf(paint) + 0.5) / PAINT.length;
export const parkingPaints = random => PAINT.map(paint => ({ paint, order: random() }))
  .sort((a, b) => a.order - b.order).map(({ paint }) => paint);

const models = [
  [vireo, vireoSeats, 'Vireo Coupé'],
  [mote, moteSeats, 'Mote Hatch'],
  [halden, haldenSeats, 'Halden SUV'],
  [tolvan, tolvanSeats, 'Tolvan Box Truck'],
  [skarv, skarvSeats, 'Skarv GT'],
  [linden, lindenSeats, 'Linden Saloon'],
];
// BUS-2: the 12 m city bus is built in code (GameSystems vehicle-render): its definition and seats come from the same measurements
// the bus fleet draws, and the bus fleet draws it (vehicles/procedural.js). The transit driver's shift uses it.
const cityBus = cityBusVehicle();
models.push([cityBus.definition, cityBus.seats, 'City Bus']);

// Traffic driving profiles: body length for gaps and stop lines, IDM car-following, pure-pursuit geometry and MOBIL
// politeness. The truck accelerates and brakes gently, keeps a longer time gap, looks further ahead through turns
// (its 4.2 m wheelbase cuts corners with a short look-ahead) and changes lanes reluctantly.
const TRAFFIC_PROFILES = {
  city_bus: { length: 12, wheelbase: 5.9, maxSteer: 0.6, lookahead: 5.2, politeness: 0.8, paceScale: 0.9,
    idm: Object.freeze({ timeGap: 1.5, minGap: 2.4, acceleration: 1.1, braking: 2.6, exponent: 4 }) },
  tolvan_box: { length: 7.75, wheelbase: 4.2, maxSteer: 0.66, lookahead: 4.6, politeness: 0.6, paceScale: 0.9,
    idm: Object.freeze({ timeGap: 1.6, minGap: 2.6, acceleration: 1.05, braking: 2.4, exponent: 4 }) },
  // The mid-engine sports car (carkit Skarv GT) drives a little over the pace, pulls away and brakes harder, follows
  // closer and changes lanes more readily than the family cars.
  skarv_gt: { wheelbase: 2.68, maxSteer: 0.46, politeness: 0.18, paceScale: 1.1,
    idm: Object.freeze({ timeGap: 0.95, minGap: 1.7, acceleration: 2.9, braking: 3.8, exponent: 4 }) },
  // The long-wheelbase luxury saloon is driven heavy and smooth: soft acceleration and braking, a longer gap, unhurried
  // and polite lane changes, a touch under the pace; its 3.2 m wheelbase looks a little further through turns.
  linden_saloon: { length: 5.43, wheelbase: 3.2, maxSteer: 0.52, lookahead: 3.1, politeness: 0.5, paceScale: 0.96,
    idm: Object.freeze({ timeGap: 1.35, minGap: 2.2, acceleration: 1.5, braking: 2.7, exponent: 4 }) },
};
// Fuel leak points that differ from the car layout (the truck's tank hangs on the right frame rail).
const LEAKS = { tolvan_box: [0.8, 0.42, 0.55] };
// Engine points (smoke, fire) that are not under the bonnet: the Skarv GT's V8 sits behind the cabin, under its glass cover.
const ENGINES = { skarv_gt: [0, 0.72, -0.96] };
// Engine loudness against the default car (1): the luxury saloon is quiet, inside and out.
const ENGINE_GAIN = { linden_saloon: 0.55 };

const catalog = new Map(models.map(([raw, layout, label]) => {
  const definition = loadVehicleDefinition(raw, layout);
  const seats = definition.seats.seats;
  const driver = seats.find(seat => seat.id === 'driver');
  const passenger = seats.find(seat => seat.door !== driver.door && !seat.requiresFrontSeatFolded &&
    definition.parts[seat.door].side !== definition.parts[driver.door].side);
  const [width, height, length] = definition.dimensionsM;
  const hood = Object.keys(definition.parts).find(id => definition.parts[id].kind === 'hood');
  const [hoodX, hoodY] = raw.parts[hood].pivot;
  return [definition.id, {
    definition, label, seats, driver, passenger,
    doors: Object.keys(definition.parts).filter(id => definition.parts[id].kind === 'door'),
    anchors: Object.fromEntries(Object.entries(definition.parts).map(([id, part]) => {
      const pivot = raw.parts[id].pivot;
      const seat = seats.find(seat => seat.door === id);
      // Long-overhang bodies (the truck's box) put the rear opening behind the bounding-box midpoint.
      const point = seat?.entry ?? (part.side === 'front' ? [0, 0, Math.max(length / 2, pivot[2] + 0.2) + 0.4] :
        part.side === 'rear' ? [0, 0, Math.min(-length / 2, pivot[2] - 0.2) - 0.4] :
          [Math.sign(pivot[0]) * (width / 2 + 0.4), 0, pivot[2]]);
      return [id, point];
    })),
    engine: ENGINES[definition.id] ?? [hoodX, hoodY - (definition.schema === 1 ? 0.10 : 0.08), length * 0.31],
    leak: LEAKS[definition.id] ?? (definition.schema === 1 ? [0.57, 0.34, -1.42] : [width * 0.24, 0.34, -length * 0.30]),
    traffic: Object.freeze({ ...DEFAULT_TRAFFIC_PROFILE, paceScale: 1, ...TRAFFIC_PROFILES[definition.id] }),
    engineGain: ENGINE_GAIN[definition.id] ?? 1,
    roofHeight: definition.schema === 1 ? 1.53 : height,
    // Chase camera: cars use the default boom; long or tall bodies (the truck) pull it back and up to keep the road visible.
    chase: Object.freeze({ boom: length > 5.5 ? length / 4.1 : 1, lift: height > 2.2 ? (height - 1.6) * 1.15 : 0 }),
  }];
}));

// Traffic mix per district. The Linden luxury saloon is the car of the money: most common in Ledger Heights (downtown) and
// Mallowmere Park, seen on the highway and in the suburbs, rare at the docks (a boss visiting) and absent from industry.
// Sports cars (the Skarv GT) are a few per cent of traffic: most downtown and on the highway, none at the docks.
const TRAFFIC = [['mote_hatch', 46], ['vireo_coupe', 27], ['halden_suv', 16], ['tolvan_box', 6], ['linden_saloon', 5], ['skarv_gt', 3]];
const DISTRICT_TRAFFIC = {
  downtown: [['mote_hatch', 38], ['vireo_coupe', 26], ['halden_suv', 18], ['tolvan_box', 6], ['linden_saloon', 12], ['skarv_gt', 6]],
  suburbs: [['mote_hatch', 52], ['vireo_coupe', 20], ['halden_suv', 24], ['tolvan_box', 4], ['linden_saloon', 4], ['skarv_gt', 2]],
  docks: [['tolvan_box', 56], ['halden_suv', 22], ['mote_hatch', 14], ['vireo_coupe', 8], ['linden_saloon', 2]],
  industrial: [['tolvan_box', 38], ['halden_suv', 27], ['mote_hatch', 22], ['vireo_coupe', 13]],
  park: [['mote_hatch', 48], ['vireo_coupe', 30], ['halden_suv', 12], ['linden_saloon', 10], ['skarv_gt', 3]],
  highway: [['vireo_coupe', 30], ['halden_suv', 21], ['tolvan_box', 23], ['mote_hatch', 26], ['linden_saloon', 6], ['skarv_gt', 5]],
};
export const PARKING_WEIGHTS = [['mote_hatch', 46], ['vireo_coupe', 23], ['halden_suv', 20], ['tolvan_box', 7], ['linden_saloon', 8],
  ['skarv_gt', 1]];
// Wealthy districts park more sports cars at the kerb and in the lots: downtown (in the real world the core and the mid-rise
// blocks both record as downtown), where the parking kit already fits the most alarms.
const DISTRICT_PARKING = {
  downtown: [['mote_hatch', 38], ['vireo_coupe', 24], ['halden_suv', 19], ['tolvan_box', 5], ['linden_saloon', 10], ['skarv_gt', 8]],
};
/** The parked-car weights for a slot's district (the city-wide table where the district has none). */
export const parkingWeights = district => DISTRICT_PARKING[district] ?? PARKING_WEIGHTS;

export function chooseModel(table, roll) {
  let remaining = roll * table.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [id, weight] of table) {
    remaining -= weight;
    if (remaining < 0) return id;
  }
  return table.at(-1)[0];
}

// Models that left the game. Saves, garage records and replays that name one resolve to its replacement.
const RETIRED_MODELS = Object.freeze({ aster_sedan: DEFAULT_MODEL });
export const isRetiredModel = id => Object.hasOwn(RETIRED_MODELS, id);
export const canonicalModelId = id => (isRetiredModel(id) ? RETIRED_MODELS[id] : id);

/** Engine loudness of a model against the default car (1); unknown ids are 1. */
export const engineGain = id => catalog.get(canonicalModelId(id))?.engineGain ?? 1;

export function vehicleModel(id = DEFAULT_MODEL) {
  const model = catalog.get(canonicalModelId(id));
  if (!model) throw new RangeError(`Unknown vehicle model: ${id}`);
  return model;
}

// T1 transit: a city bus on the lane rails. 12 m body, gentle acceleration, a long time gap, no lane changes unless blocked.
const BUS_TRAFFIC_PROFILE = Object.freeze({ ...DEFAULT_TRAFFIC_PROFILE, paceScale: 0.9, length: 12, wheelbase: 5.9, maxSteer: 0.6, lookahead: 5.2,
  politeness: 0.8, idm: Object.freeze({ timeGap: 1.5, minGap: 2.4, acceleration: 1.1, braking: 2.6, exponent: 4 }) });
export const trafficProfile = actor => actor.role === 'bus' ? BUS_TRAFFIC_PROFILE : vehicleModel(trafficModel(actor)).traffic;

/**
 * The rear seat a civilian traffic car carries a third occupant in (B1), or null. Fixtures set actor.rear; otherwise
 * about 40% of the four-door cars that carry a front passenger also carry someone behind the driver. Models whose rear
 * seats are reached through a front door (the Vireo and Mote fold) and the cab-only truck never do. Fixed per car (a
 * hash of its serial, so it draws nothing from the traffic random stream).
 */
export function trafficRear(actor) {
  if (actor.rear !== undefined) return actor.rear;
  if (actor.role !== 'civilian' || !actor.passenger) return null;
  const model = vehicleModel(trafficModel(actor));
  const seat = model.seats.find(seat => seat.id.startsWith('rear') && !seat.requiresFrontSeatFolded &&
    seat.door !== model.driver.door && model.definition.parts[seat.door].side === model.definition.parts[model.driver.door].side);
  const serial = Number(actor.id.slice('traffic-'.length)) || 0;
  return seat && (Math.imul(serial ^ 0x5bd1e995, 0x27d4eb2d) >>> 0) / 2 ** 32 < 0.4 ? seat.id : null;
}

export function trafficModel(actor) {
  if (actor.modelId) return actor.modelId;
  if (SERVICES[actor.role]) return actor.modelId = SERVICES[actor.role].modelId;
  const serial = Number(actor.id.slice('traffic-'.length));
  const roll = (Math.imul(serial, 0x9e3779b1) >>> 0) / 2 ** 32;
  return actor.modelId = actor.role === 'civilian' ? chooseModel(DISTRICT_TRAFFIC[actor.district] ?? TRAFFIC, roll) : POLICE_MODEL;
}
