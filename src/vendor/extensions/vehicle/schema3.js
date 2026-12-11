// Vehicle definition schema 3: a strict superset of schema 2 (docs/vehicle_model_spec.md, docs/VEHICLE_SYSTEM_DIRECTION_2026-12 §5).
// Every schema 2 key keeps its meaning; schema 3 adds a vehicle `class`, a `platform` link and per-part metadata. The JSON Schemas
// that describe the file in full belong to the vehicle-spec extension (`validateVehicleDefinition`); a host passes that validator as
// `loadVehicleDefinition(json, seats, { validateSchema3 })`. This module holds the checks the loader itself relies on, so schema 3
// loads without it, and the names of what schema 3 adds.
export const VEHICLE_CLASSES = Object.freeze(['car', 'motorcycle', 'bicycle', 'boat', 'helicopter', 'plane', 'bus', 'rail']);
/** Part kinds schema 3 allows besides the schema 2 closures (door, hood, trunk, hatch, tailgate, fuel_flap). */
export const CLASS_PART_KINDS = Object.freeze(['canopy', 'fork', 'swingarm', 'chain', 'handlebar', 'hull_section', 'propeller',
  'rudder', 'rotor_main', 'rotor_tail', 'aileron', 'elevator', 'flap', 'gear', 'kickstand', 'mirror', 'bumper', 'glass', 'lamp', 'fixed',
  'bogie', 'cab_door', 'coupler', 'current_collector', 'fairing', 'panel', 'ramp', 'spoiler', 'wing']);
/** Sides schema 3 parts may name besides schema 2's left, right, front, rear and null. */
export const CLASS_PART_SIDES = Object.freeze(['centre', 'top']);
export const JOINT_TYPES = Object.freeze(['hinge', 'slide', 'spin', 'fixed', 'bolted']);
export const GLASS_TYPES = Object.freeze(['laminated', 'tempered', 'acrylic']);
/** Optional per-part keys schema 3 adds. The loader carries them through unchanged once they validate. */
export const PART_META_KEYS = Object.freeze(['slot', 'joint', 'massKg', 'attach', 'zone', 'deform', 'glass', 'component', 'material',
  'repair', 'collider']);
/** Optional per-seat keys schema 3 adds to `gamesystems.vehicle-seats.v1`. */
export const SEAT_META_KEYS = Object.freeze(['pose', 'hPoint', 'mountSide', 'ik', 'helmet', 'ejectable', 'carjack', 'role', 'group', 'facing', 'priority', 'doorSet', 'standingHold']);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const number = value => typeof value === 'number' && Number.isFinite(value);
const vec3 = value => Array.isArray(value) && value.length === 3 && value.every(number);

/**
 * Structural checks of the schema 3 additions. Returns `{ ok, errors: [{ path, message }] }`, the shape vehicle-spec's validators use.
 * `ok` false makes `loadVehicleDefinition` throw.
 */
export function validateSchema3Structure(raw) {
  const errors = [];
  const bad = (path, message) => errors.push({ path, message });
  if (!isObject(raw)) return { ok: false, errors: [{ path: '', message: 'must be an object' }] };
  if (raw.schema !== 3) bad('schema', 'must be 3');
  if (raw.class !== undefined && !VEHICLE_CLASSES.includes(raw.class)) bad('class', `must be one of ${VEHICLE_CLASSES.join(', ')}`);
  if (raw.platform !== undefined && (typeof raw.platform !== 'string' || !raw.platform)) bad('platform', 'must be a platform id');
  if (raw.description !== undefined && typeof raw.description !== 'string') bad('description', 'must be a string');
  if (!isObject(raw.parts)) bad('parts', 'must be an object');
  else for (const [id, part] of Object.entries(raw.parts)) {
    const at = key => `parts.${id}.${key}`;
    if (!isObject(part)) { bad(`parts.${id}`, 'must be an object'); continue; }
    if (part.slot !== undefined && (typeof part.slot !== 'string' || !part.slot)) bad(at('slot'), 'must be a slot id');
    if (part.joint !== undefined) {
      if (!isObject(part.joint) || !JOINT_TYPES.includes(part.joint.type)) bad(at('joint'), `type must be one of ${JOINT_TYPES.join(', ')}`);
      else {
        if (part.joint.axis !== undefined && !vec3(part.joint.axis)) bad(at('joint.axis'), 'needs three finite numbers');
        if (part.joint.limits !== undefined && !(Array.isArray(part.joint.limits) && part.joint.limits.length === 2 && part.joint.limits.every(number)))
          bad(at('joint.limits'), 'needs [min, max]');
        if (part.joint.latch !== undefined && !(isObject(part.joint.latch) && number(part.joint.latch.strength) && part.joint.latch.strength >= 0))
          bad(at('joint.latch'), 'needs a nonnegative strength');
      }
    }
    if (part.massKg !== undefined && !(number(part.massKg) && part.massKg >= 0)) bad(at('massKg'), 'must be a nonnegative number');
    if (part.attach !== undefined) {
      if (!isObject(part.attach)) bad(at('attach'), 'must be an object');
      else for (const key of ['breakImpulseNs', 'crushOpenM', 'crushDetachM', 'hingeBendNs']) {
        if (part.attach[key] !== undefined && !(number(part.attach[key]) && part.attach[key] >= 0)) bad(at(`attach.${key}`), 'must be a nonnegative number');
      }
    }
    if (part.deform !== undefined) {
      if (!isObject(part.deform)) bad(at('deform'), 'must be an object');
      else {
        for (const key of ['stiffness', 'maxCrushM']) {
          if (part.deform[key] !== undefined && !(number(part.deform[key]) && part.deform[key] >= 0)) bad(at(`deform.${key}`), 'must be a nonnegative number');
        }
        if (part.deform.foldLines !== undefined && !Array.isArray(part.deform.foldLines)) bad(at('deform.foldLines'), 'must be a list');
      }
    }
    if (part.glass !== undefined && !GLASS_TYPES.includes(part.glass)) bad(at('glass'), `must be one of ${GLASS_TYPES.join(', ')}`);
    for (const key of ['zone', 'component', 'material', 'repair', 'collider']) {
      if (part[key] !== undefined && typeof part[key] !== 'string' && !isObject(part[key]) && !Array.isArray(part[key])) bad(at(key), 'has an unsupported type');
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Formats a validator result for an error message. */
export const describeSchema3Errors = errors => errors.slice(0, 8).map(({ path, message }) => `${path || '(root)'}: ${message}`).join('; ');
