import * as THREE from 'three';
import { createVehicleSystem } from '../../vendor/extensions/vehicle/index.js';
import { WHEEL_NAMES, createVehicleDynamicsSystem } from '../../vendor/extensions/vehicle-dynamics/index.js';
import { createVehicleFuelPort } from '../../vendor/extensions/vehicle/fuel-port.js';
import { COLLISION, FIXED_STEP } from '../physics.js';
import { nearestHit } from '../combat/resolve.js';
import { CARJACK_SPEED, createCarjack } from '../../systems/traffic/carjack.js';
import { CAR_LOD, PARKED_SLOT_POOL, districtParking, parkedCars, placeParked, REFILL_CLEARANCE, vehicleLOD } from './parking.js';
import { createVehicleInteraction, entryRefusal, stopped, upY } from './interaction.js';
import { traceVehicle } from './trace.js';
import { cacheVehicleModels } from './visuals.js';
import { createCarMaterials } from './car-materials.js';
import { PROCEDURAL } from './procedural.js';
import { DEFAULT_MODEL, PARKING_WEIGHTS, canonicalModelId, chooseModel, parkingPaints, parkingWeights, trafficModel, trafficRear, vehicleModel } from './catalog.js';
import { transferCargo } from './cargo.js';
import { createDrivingCheckpoint } from './checkpoint.js';
import { SITE_CLEARANCE, SERVICES, serviceForVehicle } from '../emergency/config.js';
import { newDamage, reportDamage } from '../../vendor/extensions/vehicle-damage/index.js';
import { DAMAGE_STAGES, engineMisfire, engineStage, hasChassisDamage } from './damage.js';
import { bodyTuning } from './collider-tuning.js';
import { createCarEntry } from './car-entry.js';
import { ENTER_MAX, SHAKE_CHANCE, STOPPED_SPEED, diveDamage, exitChoice } from './moving-transfer.js';
import { createHitReactor } from '../../vendor/extensions/hitreact/index.js';
import { COMBAT_QUALITY } from '../combat/quality.js';
import { createPuppetPool, vehicleAnchors } from './car-actions.js';
import { createNpcCarjack, createOccupantExit } from './car-scenes.js';
import { ccCharacters } from '../../vendor/extensions/character-cc/index.js';
import { DRIVER_CAST, OFFICER_CAST, adoptLook, castOptions, driverLook, lookRandom, rollLook } from '../people/appearance.js';
import { dressRig, loadHats, prepareRig, showHat } from '../people/dress.js';
import { occupantLook, occupantRole } from '../people/occupants.js';
import { requireVendor } from '../vendor-capabilities.js';
import { createParking } from '../parking/index.js';
import { createVehicleImpostors } from '../../vendor/extensions/vehicle-render/impostors.js';
import { kerbSlots, lotSlots } from '../parking/city-slots.js';

// C12: carjack puppets are the traffic drivers' rigs (people/appearance.js DRIVER_CAST); each pull-out dresses its
// puppet in the look the seat showed (people/occupants.js). Looks are cast indices or { cast, ...look }.
const PUPPET_LOOKS = DRIVER_CAST.map((_, i) => i);
// The extracting officer wears the patrol uniform and cap.
const OFFICER_LOOKS = ['officer'];
const OFFICER_LOOK = rollLook(lookRandom(77), OFFICER_CAST[0], 'police');
// NPC carjacks play animated within this distance of the player (metres per quality tier; beyond it, or on MINIMAL,
// the crime system's timed carjack runs as before).
const NPC_SCENE_RANGE = { HIGH: 45, MEDIUM: 40, LOW: 28, MINIMAL: 0 };
const SOLIDS = COLLISION.city | COLLISION.vehicle;
const ALL = SOLIDS | COLLISION.player | COLLISION.pedestrian;
// B11: how far outside a car's box every segment of a body thrown from it must be before the body collides with cars:
// the thickest segment's radius (the upper chest, about 0.15 m) and as much again for slack
const RAGDOLL_CLEARANCE = 0.3;
const RADIUS = 0.34;
const PARKED = { throttle: 0, brake: 1, steer: 0, gear: 1, handbrake: true };
const position = new THREE.Vector3();
const forward = new THREE.Vector3();
const rotation = new THREE.Quaternion();
const propList = [], propMovers = new Map(), propLocal = new THREE.Vector3();
let propSerial = 0;
const heading = quaternion => {
  forward.set(0, 0, 1).applyQuaternion(rotation.fromArray(quaternion));
  return Math.atan2(forward.x, forward.z);
};

function isMoving(state) {
  return Math.hypot(state.linear[0], state.linear[2]) > 0.08 ||
    Math.abs(state.linear[1]) > 0.16 || Math.hypot(...state.angular) > 0.09;
}

function escapeAnchors(car, model) {
  const yaw = heading(car.quaternion);
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
  const at = new THREE.Vector3(car.position[0], car.position[1], car.position[2]);
  const world = local => new THREE.Vector3().fromArray(local).applyQuaternion(q).add(at).toArray();
  const [width, , length] = model.definition.dimensionsM;
  return [
    ...[model.driver, model.passenger].map(({ door, entry: [x, , z] }) => {
      const side = Math.sign(x);
      return { door, entry: world([side * (width / 2 - 0.04), 0, z]),
        exit: world([side * (width / 2 + 0.91), 0, z]) };
    }),
    ...[1, -1].map(side => ({ entry: world([0, 0, side * (length / 2 - 0.21)]),
      exit: world([0, 0, side * (length / 2 + 0.54)]) })),
  ];
}

export function createCityVehicles({ city, scene, renderer, physics, player, input, stepWorld, emit, message, invalidate, test, onLOD, economy,
  timeWeather, activities, onReplayDamage, compile, quality: startQuality }) {
  // M1-E paint, wear, grime, glass and crash marks (car-materials.js); without a renderer (tests) the cars keep the plain materials.
  const carMaterials = renderer ? createCarMaterials({ scene, renderer, quality: startQuality, invalidate }) : null;
  // Paint marks drawn by the car materials live in the full mesh's wear atlas: a marked car keeps that mesh to the middle range
  // (parking.js visualLOD). The plain scratch system draws on every level, so without the materials nothing changes.
  const marked = state => Boolean(carMaterials) && state?.scratches?.length > 0;
  const models = cacheVehicleModels(new URL('vehicle-assets/', document.baseURI), onLOD, { scene, physics, group: 16, mask: COLLISION.city, emit, compile,
    materialHooks: carMaterials?.hooks });
  // Past the generated mesh LODs a car is an octahedral impostor baked from its own model (GameSystems vehicle-render).
  // Street-parked cars are keyed by their slot, so a slot drawn before its car exists hands over without a pop.
  // Bakes are held until start-up has drawn its first frames (releaseBakes); until a model is baked its cars keep their mesh.
  const impostors = renderer ? createVehicleImpostors({ renderer, scene, loadSource: (id, lod) => models.loadSource(id, lod),
    resolveModel: vehicleModel, held: true }) : null;
  const impostorKey = car => (car.parkedSlot ? `slot:${car.parkedSlot}` : `car:${car.id}`);
  const slotGhosts = new Set();
  let lodClock = 0, ghostView = null;
  // Models a car or slot past the mesh LODs waits on (start-up, or a tier switch rebakes them all). A bake lands between
  // frames, and in a still scene no LOD pass followed it: the far cars stayed on their LOD2 meshes and the kerb slots past the
  // parking radius stayed empty until the player moved. Once they are baked the game draws a frame and the pass runs again
  // (only for a model not baked yet: a full batch also refuses `show`, and that must not wake the game every frame).
  const impostorsDue = new Set();
  let impostorWait = null;
  function awaitImpostors() {
    if (impostorWait || !impostorsDue.size) return;
    impostorWait = impostors.prepare([...impostorsDue]).finally(() => {
      impostorWait = null;
      if (ghostView) ghostView.pending = true;
      invalidate();
    });
  }
  const cars = parkedCars(city);
  const districtCars = districtParking(city, cars.length + 1);
  cars.push(...districtCars);
  const ownCar = cars[0]?.id; // the car by the player's spawn is never stolen by an ambient criminal
  const retired = new Map();
  let ownedId;
  // Ambient traffic cars are drawn by the life view; keep their visuals reachable so contact damage dents them too.
  const ambientVisuals = new Map();
  const curbLanes = new Set(cars.map(car => car.lane));
  const lookup = new Map(cars.map(car => [car.id, car]));
  const slots = [...parkedCars(city, PARKED_SLOT_POOL), ...districtCars].map(({ slot, lane, anchor, yaw }) => ({ slot, lane, anchor, yaw }));
  let serial = cars.length; // fresh kerb cars take the next aster-N id, never a reused one
  const modelFor = id => vehicleModel(lookup.get(id).modelId);
  const stateOf = (car, previous = car.state?.engineStage ?? 'clean') => {
    const state = dynamics.state(car.id);
    return { ...state, modelId: car.modelId, engineHealth: 1 - state.engineDamage,
      engineStage: engineStage(state.engineDamage, state.destroyed, previous) };
  };
  const lockDoors = (id, value, notify = false) => {
    const doors = modelFor(id).doors;
    const before = notify ? core.state(id).parts : null;
    for (const door of doors) core.setLocked(id, door, value);
    if (before && doors.some(door => before[door].locked !== !!value)) {
      emit('vehicle:lock', { id, position: lookup.get(id).state?.position });
    }
  };
  const events = [];
  const movingPanels = new Set();
  // Door fractions as the core reports them (vehicle:part), read by the animated transfers every frame without a core snapshot.
  const panelFractions = new Map();
  // Carjack / extraction state shared with the city view: seats whose occupant an animated action currently draws (car id ->
  // Set of seat ids).
  const hiddenSeats = new Map();
  const hideSeat = (id, seat) => {
    if (!hiddenSeats.has(id)) hiddenSeats.set(id, new Set());
    hiddenSeats.get(id).add(seat);
  };
  const animateTransfers = typeof location === 'undefined' || new URLSearchParams(location.search).get('carActions') !== 'off';
  let inventory, fireFuses;
  let activityBrake = false;
  let rays = 0;
  let activeImpacts = 0;
  let lastImpactAt = -Infinity;
  let priorityUntil = 0;
  let weatherLights = false;
  const core = createVehicleSystem({ emit(name, detail) {
    if (name === 'vehicle:part') panelFractions.set(`${detail.id}:${detail.part}`, detail.fraction);
    if (name === 'vehicle:part' && lookup.has(detail.id)) lookup.get(detail.id).dirty = true;
    if (name === 'vehicle:stopped' && interaction.id === detail.id) interaction.stopped(detail.reason);
    if (name === 'vehicle:part') emit(name, { ...detail, position: lookup.get(detail.id)?.state?.position });
    else emit(name, detail);
  } });
  const dynamics = createVehicleDynamicsSystem({
    vehicle: core, physics: { ...physics, raycast(...args) { rays++; return physics.raycast(...args); } },
    stepPhysics: stepWorld,
    isPedestrian: handle => handle.userData.player === true || Boolean(handle.userData.pedestrianId),
    enginePowerMultiplier: engineMisfire,
    scrapeEvents: true,
    // ?crashTilt=off turns off the pitch/roll limit during car-to-car contact (head-on ride-over fix) for before/after runs.
    ...(typeof location !== 'undefined' && new URLSearchParams(location.search).get('crashTilt') === 'off' ? { crashTiltRate: null } : {}),
    // ?rest=off turns off the idle path (a parked car costs nothing until touched) for before/after runs.
    ...(typeof location !== 'undefined' && new URLSearchParams(location.search).get('rest') === 'off' ? { restAfterTicks: 0 } : {}),
    emit: vehicleEvent,
  });
  requireVendor('vehicle-dynamics', dynamics);

  function vehicleEvent(name, detail) {
    if (name === 'vehicle:crumple') {
      // The visible crush of a crash (vehicle-damage crumple): reported from a low delta-v, with or without health damage.
      const car = lookup.get(detail.id);
      if (car) {
        recordImpact(car, detail);
        (car.visual ?? ambientVisuals.get(car.id))?.impact(detail, car.state);
        car.dirty = true;
        invalidate();
      }
    }
    if (name === 'vehicle:scratch') {
      // Paint scratches (a scrape, a bump, gashes round a dent): the strokes live in the car's damage record; the visual paints them.
      const car = lookup.get(detail.id);
      if (car) {
        car.state = stateOf(car);
        car.dirty = true;
        (car.visual ?? ambientVisuals.get(car.id))?.scratched(detail.strokes);
        if (!detail.extended || (performance.now() - (car.scratchRecordedAt ?? -Infinity) > 400)) {
          car.scratchRecordedAt = performance.now();
          captureDamage(car);
        }
        invalidate();
      }
    }
    if (name === 'vehicle:damaged') {
      const car = lookup.get(detail.id);
      if (car) {
        const previous = car.state.engineStage;
        refreshDamage(car);
        reportDamage(emit, detail, previous);
        recordImpact(car, detail);
        (car.visual ?? ambientVisuals.get(car.id))?.impact(detail, car.state);
        invalidate();
      }
    }
    if (['vehicle:impact', 'vehicle:engine-fire', 'vehicle:destroyed', 'vehicle:pedestrian-hit'].includes(name)) {
      // where, and what it met (the other body's ids): a smoke that expects a wall can tell a lamp post or a passing car from it
      const other = detail.other?.userData;
      events.push({ type: name, id: detail.id, speed: detail.speed, surface: detail.surface, point: detail.point ?? null,
        other: other ? { vehicleId: other.vehicleId, pedestrianId: other.pedestrianId, player: other.player } : null });
      if (events.length > 32) events.shift();
    }
    if (name === 'vehicle:destroyed' && detail.id === ownedId) {
      lookup.get(ownedId).lost = true;
      ownedId = undefined;
      emit('vehicle:ownership-lost', { id: detail.id });
    }
    if (name.startsWith('vehicle:tire-')) {
      const car = lookup.get(detail.id);
      if (car) car.dirty = true;
      if (car && name === 'vehicle:tire-detached') captureDamage(car, stateOf(car));
      if (detail.cause === 'shot' || interaction.id === detail.id) {
        const label = { FL: 'Front left', FR: 'Front right', RL: 'Rear left', RR: 'Rear right' }[detail.wheel];
        message(`${label} tire · ${detail.state === 'rim' ? 'riding on the rim' : detail.state}`);
      }
    }
    if (name === 'vehicle:pedestrian-hit' && detail.other?.userData.player && detail.id !== interaction.protectedId) {
      player.hitByCar(detail.impulse);
      emit('player:knock-down', detail);
      message('Hit by a car.');
    }
    if (interaction.id === detail.id) {
      const now = performance.now();
      if (name === 'vehicle:impact') {
        activeImpacts++;
        if (now >= priorityUntil && now - lastImpactAt > 450) {
          lastImpactAt = now;
          message(`Impact · ${Math.round(detail.speed * 3.6)} km/h`);
        }
      } else if (name === 'vehicle:engine-fire' || name === 'vehicle:destroyed') {
        priorityUntil = now + 3800;
        message(name === 'vehicle:destroyed' ? 'Vehicle destroyed.' : 'Engine fire!');
      }
    }
    emit(name, detail);
  }

  // Every crush and hit reaches the visual as it happens; a rebuilt visual (LOD change, quality change) replays them in order, which
  // rebuilds the same crumple (the deformer is deterministic and files one crash's reports under its crash id). One entry per crash
  // and 0.5 m cell keeps the latest (largest delta-v) report of that crash; hits without a crash id (shots) each keep their own.
  const MAX_IMPACTS = 32;
  let hitSerial = 0;
  function recordImpact(car, { zone, localPoint, localNormal, damage, deltaV, crash }) {
    if (!localPoint) { captureDamage(car); return; }
    car.impacts ??= new Map();
    const key = crash === undefined ? `hit-${++hitSerial}` : `${crash}:${localPoint.map(value => Math.round(value / 0.5)).join(',')}`;
    car.impacts.delete(key);
    car.impacts.set(key, { zone, localPoint, localNormal, damage, deltaV, crash });
    if (car.impacts.size > MAX_IMPACTS) car.impacts.delete(car.impacts.keys().next().value);
    captureDamage(car);
  }

  function captureDamage(car, state = car.state) {
    car.replayDamage = { impacts: car.impacts ? [...car.impacts.values()] : [],
      health: state.health, zones: state.zones, tires: state.tires,
      ...(state.scratches?.length ? { scratches: state.scratches.map(stroke => ({ ...stroke })) } : {}) };
    onReplayDamage?.(car.id, car.replayDamage);
  }

  function refreshDamage(car) {
    if (!car) return;
    const previous = car.state.engineStage;
    car.state = stateOf(car);
    car.dirty = true;
    if (previous !== car.state.engineStage) emit('vehicle:engine-stage', { id: car.id, stage: car.state.engineStage });
  }

  function exitTarget(id, anchor) {
    const [x, y, z] = anchor.exit;
    const ignore = dynamics.body(id);
    const mask = COLLISION.city;
    const floor = physics.raycast([x, y + 0.65, z], [x, y - 1.6, z], { mask });
    if (!floor || floor.normal[1] < 0.65) return null;
    const ex = x - anchor.entry[0], ez = z - anchor.entry[2], length = Math.hypot(ex, ez);
    const dx = ex / length, dz = ez / length;
    const ground = floor.point[1];
    for (const offset of [-RADIUS, 0, RADIUS]) {
      const shiftX = -dz * offset, shiftZ = dx * offset;
      const endX = x + shiftX, endZ = z + shiftZ;
      for (const height of [0.2, 0.87, 1.53]) {
        const py = ground + height;
        if (physics.raycast([anchor.entry[0] + shiftX - dx * 0.65, py, anchor.entry[2] + shiftZ - dz * 0.65],
          [endX + dx * RADIUS, py, endZ + dz * RADIUS], { mask: SOLIDS, ignore, skipBackfaces: false })) return null;
      }
      if (physics.raycast([endX, ground + 0.06, endZ], [endX, ground + 1.81, endZ],
        { mask: SOLIDS, ignore, skipBackfaces: false })) return null;
    }
    return { position: floor.point, facing: [dx, 0, dz] };
  }

  function syncMasks() {
    for (const { id } of cars) {
      const body = dynamics.body(id);
      if (body) physics.setCollisionMask(body, id === interaction.protectedId ? ALL & ~COLLISION.player : ALL);
    }
  }

  const animatedCar = id => animateTransfers && Boolean(player.setRider && vehicleAnchors(lookup.get(id)?.modelId));
  const doorFraction = (id, door) => {
    const key = `${id}:${door}`;
    if (!panelFractions.has(key)) panelFractions.set(key, core.state(id).parts[door]?.fraction ?? 0);
    return panelFractions.get(key);
  };
  let puppetProvider;
  async function createPuppet(look) {
    puppetProvider ??= ccCharacters({ assetsURL: new URL('avatar-assets/', document.baseURI).href, quality: 'low' });
    const officer = look === 'officer';
    const cast = officer ? OFFICER_CAST[0] : DRIVER_CAST[look];
    const initial = officer ? OFFICER_LOOK : driverLook(`puppet-${look}`, null, look);
    const [, character] = await Promise.all([loadHats(), puppetProvider.create({ kind: 'npc', options: castOptions(cast, initial) })]);
    character.wardrobe = prepareRig(character, { hat: true });
    dressRig(character.wardrobe, initial);
    showHat(character.wardrobe, officer);
    return character;
  }
  // A taken puppet wears the requested look (an index alone keeps the last one). When the seat's rig is busy and another
  // driver rig stands in, it adopts the look (skin, hair colour, garment colours; a hat only on short hair or none).
  function dressPuppet(puppet, look) {
    if (!look || typeof look !== 'object') return;
    const fitted = Number.isInteger(look.cast) && look.cast !== puppet.look ? adoptLook(DRIVER_CAST[puppet.look], look) : look;
    dressRig(puppet.character.wardrobe, fitted);
    showHat(puppet.character.wardrobe, true);
  }
  // four civilians: the player's carjack victim and the two others getting out, or an NPC carjack's thief and driver
  const puppets = animateTransfers && player.setRider
    ? createPuppetPool({ scene, looks: PUPPET_LOOKS, size: 4, createCharacter: createPuppet, dress: dressPuppet, prepare: compile }) : null;
  const officers = puppets && createPuppetPool({ scene, looks: OFFICER_LOOKS, size: 1, createCharacter: createPuppet, prepare: compile });
  // Load the puppets after start-up, off the first frames.
  if (puppets) setTimeout(() => { puppets.preload(); officers.preload(); }, 6000);
  const carEntry = createCarEntry({
    player, puppets,
    carState: id => lookup.get(id)?.state ?? null,
    setDoor(id, door, fraction) {
      if (!lookup.has(id)) return;
      if (core.setPart(id, door, fraction)) movingPanels.add(id);
    },
    doorFraction,
    onEvent: detail => emit('vehicle:transfer-marker', detail),
    // B11: a body thrown from a moving car tumbles as a ragdoll where the combat tier has ragdolls (a canned fall otherwise)
    ragdoll(character) {
      if (!(COMBAT_QUALITY[sceneQuality]?.ragdolls > 0)) return null;
      // a body on the ground is in the pedestrian layer, which cars collide with; it starts with the city only, since
      // it begins inside the car's door (ragdollClear adds cars once it is out)
      const reactor = createHitReactor(THREE, { character, physics,
        config: { ragdoll: { enabled: true, recenter: true, group: COLLISION.pedestrian, mask: COLLISION.city } } });
      if (reactor.ragdollEnabled) return reactor;
      reactor.dispose();
      return null;
    },
    // B11: true once every segment of a body thrown from car `id` is outside that car's box, grown by RAGDOLL_CLEARANCE
    // (the thickest segment's radius and some slack): from then on the body collides with cars, so a car that rolls on
    // or rebounds off a wall into it shoves it rather than passing through. A car that has gone lets it collide at once.
    ragdollClear(reactor, id) {
      const state = lookup.get(id)?.state;
      if (state) {
        const [width, , length] = modelFor(id).definition.dimensionsM;
        const yaw = heading(state.quaternion), s = Math.sin(yaw), c = Math.cos(yaw);
        for (const { center } of Object.values(reactor.driver.read())) {
          const dx = center[0] - state.position[0], dz = center[2] - state.position[2];
          if (Math.abs(dx * c - dz * s) < width / 2 + RAGDOLL_CLEARANCE && Math.abs(dx * s + dz * c) < length / 2 + RAGDOLL_CLEARANCE) return false;
        }
      }
      reactor.setRagdollMask(SOLIDS);
      return true;
    },
  });
  /** B11: a sprint alongside a moving car stops at walls (the run-up is root motion, not the capsule). */
  const runBlocked = (a, b) => Boolean(physics.raycast([a[0], a[1] + 0.66, a[2]], [b[0], b[1] + 0.66, b[2]],
    { mask: COLLISION.city, skipBackfaces: false }));
  /** The ground under a handed-back point (the run-up and tumbles keep the start height). */
  function groundAt(at) {
    const floor = physics.raycast([at[0], at[1] + 1.2, at[2]], [at[0], at[1] - 2.5, at[2]], { mask: COLLISION.city });
    return [at[0], floor ? floor.point[1] : at[1], at[2]];
  }
  // B11: an NPC driver who sees a carjacker running alongside floors it (SHAKE_CHANCE of drivers, fixed per car) or rolls on
  const FLOOR_IT = { throttle: 1, brake: 0, steer: 0, gear: 1, handbrake: false };
  const COAST_ON = { throttle: 0, brake: 0, steer: 0, gear: 1, handbrake: false };
  let jackReactionOverride = null, jackShake = null;
  // A car whose driver shook off a runner, by id: { t, reaction, steered }. A driver who floored it keeps the foot down
  // for SHAKE_KEEP s while traffic steers (controlTraffic), then traffic drives it again (fleeing, see life.js); one who
  // rolled on is traffic's again at once. Without ambient life (debug ambient=off) nothing else steps the car, so it
  // would freeze mid-escape: the driver keeps the reaction for SHAKE_KEEP s, pulls up, and the world keeps simulating
  // until the car stands (or SHAKE_LIMIT s).
  const PULL_UP = { throttle: 0, brake: 0.35, steer: 0, gear: 1, handbrake: false };
  const SHAKE_KEEP = 2, SHAKE_LIMIT = 20;
  const shaken = new Map();
  const tooFast = () => {
    message('Too fast to get in — match its speed first.');
    return false;
  };
  function jackReaction(id) {
    if (jackReactionOverride) return jackReactionOverride;
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
    return ((h >>> 0) % 1000) / 1000 < SHAKE_CHANCE ? 'floor' : 'coast';
  }
  // Test: hold a car at a steady speed along its heading (an empty car rolling for the moving-entry smokes), by id.
  const cruise = new Map();
  // NPC carjacks in progress (B1), by car id: { scene, seat }.
  const npcScenes = new Map();
  let npcRefusal = null;
  let sceneQuality = 'MEDIUM';
  function endNpcScene(id) {
    const entry = npcScenes.get(id);
    if (!entry) return;
    npcScenes.delete(id);
    entry.scene.cancel();
    hiddenSeats.get(id)?.delete(entry.seat);
    if (!hiddenSeats.get(id)?.size) hiddenSeats.delete(id);
  }
  // The other occupants of a car the player carjacks get out on their own (B1), by car id: [scene].
  const occupantExits = new Map();
  /** Occupied seats of an ambient traffic car, driver first. */
  function trafficSeats(car) {
    if (!car?.ambient || !car.driver || !car.traffic) return [];
    const model = modelFor(car.id), seats = [model.driver.id];
    if (car.traffic.passenger && model.passenger) seats.push(model.passenger.id);
    const rear = trafficRear(car.traffic);
    if (rear) seats.push(rear);
    return seats;
  }
  /** The look of an ambient car's occupant, as life-view showed it (C12). */
  const seatLook = (car, seatId) => occupantLook(car.traffic?.id ?? car.id, seatId, occupantRole(car.traffic));
  /** Puppets climb out through their own doors one after another; returns the seats that could not get a puppet. */
  function startOccupantExits(id, seats) {
    const car = lookup.get(id), unseen = [];
    const scenes = occupantExits.get(id) ?? [];
    for (const [i, seatId] of seats.entries()) {
      const look = seatLook(car, seatId);
      const scene = animateTransfers && createOccupantExit({ pool: puppets, modelId: car.modelId, seatId, delay: 0.15 + i * 0.5,
        look,
        carState: () => lookup.get(id)?.state ?? null,
        setDoor(door, fraction) { if (lookup.has(id) && core.setPart(id, door, fraction)) movingPanels.add(id); },
        doorFraction: door => (lookup.has(id) ? doorFraction(id, door) : 0),
        onLanded(at) { emit('vehicle:occupant-landed', { id, seat: seatId, exit: at, position: lookup.get(id)?.state.position ?? at, look }); } });
      if (scene) scenes.push(scene);
      else unseen.push(seatId);
    }
    if (scenes.length) occupantExits.set(id, scenes);
    return unseen;
  }
  function endOccupantExits(id) {
    for (const scene of occupantExits.get(id) ?? []) scene.cancel();
    occupantExits.delete(id);
  }
  /** Hand the avatar back to the on-foot controller at a world ground point. */
  function standPlayer(position, yaw, velocity = null) {
    player.setSeated(false);
    player.teleport({ position, yaw, velocity });
    player.setRider?.(null);
    syncMasks();
  }
  // Leaving a moving car (B11), one key: at walking or jogging pace F steps out on the move; faster, F held for
  // BAIL_HOLD seconds jumps out (a tap says so). The split is exitChoice (moving-transfer.js).
  const BAIL_HOLD = 0.4;
  let bailHeld = null;
  /** The door side of a seat has a body's width of room. */
  function sideRoom(id, seatId) {
    const anchor = dynamics.seatPose(id, seatId);
    const side = [anchor.exit[0] - anchor.entry[0], 0, anchor.exit[2] - anchor.entry[2]];
    const from = [anchor.entry[0], anchor.entry[1] + 0.8, anchor.entry[2]];
    return !physics.raycast(from, [from[0] + side[0] * 1.4, from[1], from[2] + side[2] * 1.4],
      { mask: SOLIDS, ignore: dynamics.body(id), skipBackfaces: false });
  }
  /** B11: step out of a car rolling at walking or jogging pace; it rolls on driverless, the player runs on. */
  function stepOut() {
    const id = interaction.id, car = lookup.get(id);
    if (!car || !animatedCar(id) || upY(car.state) < 0.75) return false;
    const seatId = interaction.seat;
    if (!sideRoom(id, seatId)) {
      message('No room to step out on this side.');
      return false;
    }
    const speed = Math.hypot(car.state.linear[0], car.state.linear[2]);
    if (!interaction.bail({ kind: 'step' })) return false;
    input.setDriving(false);
    syncMasks();
    const done = (at, yaw, velocity) => {
      standPlayer(groundAt(at), yaw, velocity);
      emit('vehicle:transfer-done', { vehicleId: id, kind: 'step' });
    };
    if (!carEntry.stepOut({ id, modelId: car.modelId, seatId, onDone: done })) {
      done(dynamics.seatPose(id, seatId).exit, heading(car.state.quaternion), [...car.state.linear]);
    }
    emit('vehicle:stepped-out', { vehicleId: id, seat: seatId, speed, position: car.state.position });
    message('');
    return true;
  }
  function bail() {
    const id = interaction.id, car = lookup.get(id);
    if (!car || !animatedCar(id) || upY(car.state) < 0.75) return false;
    const seatId = interaction.seat;
    if (!sideRoom(id, seatId)) {
      message('No room to bail out on this side.');
      return false;
    }
    const velocity = [...car.state.linear];
    const released = interaction.bail();
    if (!released) return false;
    input.setDriving(false);
    syncMasks();
    const speed = Math.hypot(velocity[0], velocity[2]);
    const ignore = dynamics.body(id);
    carEntry.bail({ id, modelId: car.modelId, seatId, velocity,
      slide(a, b) {
        const hit = physics.raycast([a[0], a[1] + 0.5, a[2]], [b[0], b[1] + 0.5, b[2]], { mask: COLLISION.city, ignore, skipBackfaces: false });
        return hit ? 0 : 1;
      },
      onDone(at, yaw) {
        standPlayer(groundAt(at), yaw);
        emit('vehicle:transfer-done', { vehicleId: id, kind: 'bail' });
      } });
    emit('vehicle:bailed', { vehicleId: id, seat: seatId, speed, damage: diveDamage(speed), position: car.state.position });
    message('');
    return true;
  }
  /** An animated entry interrupted before the seat contact: give the seat back and stand where the avatar is. */
  function abortEntry(text) {
    // a running entry (B11) that is cut short leaves the car rolling and the player running on
    const coast = carEntry.movingTransfer;
    const action = carEntry.cancel();
    if (!action) return;
    const at = [0, 0, 0], q = [0, 0, 0, 1];
    carEntry.actor.placement(at, q);
    const yaw = carEntry.actor.yaw;
    interaction.release({ coast });
    input.setDriving(false);
    const car = lookup.get(action.id)?.state;
    const velocity = !coast ? null : action.phase === 'match' ? action.velocity : car ? [...car.linear] : null;
    standPlayer(coast ? groundAt(at) : [at[0], doorPose().position[1], at[2]], yaw, velocity);
    if (text) message(text);
  }
  /** After a quick-load / restore: the seated loop when the player is in a car, the on-foot controller otherwise. */
  function syncRider() {
    carEntry.cancel();
    for (const id of [...occupantExits.keys()]) endOccupantExits(id);
    pendingLanding = null;
    hiddenSeats.clear();
    const id = interaction.id;
    if (id && animatedCar(id) && carEntry.seat({ id, modelId: lookup.get(id).modelId, seatId: interaction.seat })) return;
    player.setRider?.(null);
  }
  const interaction = createVehicleInteraction({
    core, dynamics, exitTarget, message, emit, animated: animatedCar,
    escapeAnchors: car => escapeAnchors(car, modelFor(car.id)),
    driverSeat: id => modelFor(id).driver.id,
    exits: id => [modelFor(id).driver.id, modelFor(id).passenger.id],
    clearEntry(entry, from) {
      const start = [from[0], from[1] + 0.65, from[2]];
      const end = [entry.entry[0], entry.entry[1] + 0.65, entry.entry[2]];
      return !physics.raycast(start, end, { mask: SOLIDS, skipBackfaces: false });
    },
    placePlayer(seated, point, yaw, exit, quaternion, transfer) {
      const body = doorPose();
      const start = { position: body.position, yaw: player.facing, velocity: body.velocity };
      if (seated && transfer?.animate) {
        const modelId = lookup.get(transfer.id).modelId;
        // a carjack pull already chains into this entry; otherwise walk up and enter (B11: run alongside a moving car)
        const chained = carEntry.action?.id === transfer.id && carEntry.kind === 'enter';
        player.setSeated(true);
        const onSeated = () => emit('vehicle:seated', { vehicleId: transfer.id, seat: transfer.seat });
        const onAbort = (at, endYaw, velocity, reason) => {
          interaction.release({ coast: true });
          input.setDriving(false);
          standPlayer(groundAt(at), endYaw, velocity);
          message(reason === 'blocked' ? 'Couldn’t reach the door.' : 'It got away.');
          emit('vehicle:transfer-done', { vehicleId: transfer.id, kind: 'enter', aborted: reason });
        };
        if (chained || (transfer.moving ?
          carEntry.enterMoving({ id: transfer.id, modelId, entrySeat: transfer.entrySeat, claimSeat: transfer.seat, start,
            blocked: runBlocked, onSeated, onAbort }) :
          carEntry.enter({ id: transfer.id, modelId, entrySeat: transfer.entrySeat, claimSeat: transfer.seat, start, onSeated }))) {
          input.setDriving(true);
          syncMasks();
          return;
        }
      }
      if (!seated && exit?.animate) {
        const modelId = lookup.get(exit.id).modelId;
        if (carEntry.exit({ id: exit.id, modelId, seatId: exit.exitSeat, fromSeat: exit.seat, onDone(at, endYaw) {
          // hand over where the clip put the feet when that is near the checked exit point
          const near = Math.hypot(at[0] - point[0], at[2] - point[2]) < 0.75;
          standPlayer(near ? [at[0], point[1], at[2]] : point, endYaw);
          emit('vehicle:transfer-done', { vehicleId: exit.id, kind: 'exit' });
        } })) {
          input.setDriving(false);
          syncMasks();
          return;
        }
      }
      carEntry.cancel();
      player.setRider?.(null);
      player.setSeated(seated);
      if (quaternion) yaw = heading(quaternion);
      if (exit) {
        // Face along the chassis so the on-foot camera starts on the same side as the player.
        const model = modelFor(exit.id);
        const farSide = exit.door && model.definition.parts[exit.door].side !== model.definition.parts[model.driver.door].side;
        yaw = heading(dynamics.state(exit.id).quaternion) + (farSide ? Math.PI : 0);
      }
      player.teleport({ position: point, yaw });
      input.setDriving(seated);
      syncMasks();
    },
  });

  // Door-reach and abort mechanics measure from the capsule's own spot (suspended at the door), not from the puppet the player sees.
  function doorPose() { return (player.getBodyPose ?? player.getPose)(); }

  // While the avatar is in a car the capsule stays suspended at the door; player.getPose() follows the rider puppet, or this seat.
  player.setSeatTracker?.(() => {
    const id = interaction.id;
    return id && lookup.has(id) ? dynamics.seatPose(id, interaction.seat).position : null;
  });

  function addCar(car, tier = 'minimal', motion) {
    const { definition } = vehicleModel(car.modelId);
    core.add(car.id, { position: car.position, heading: car.yaw, definition });
    core.setLights(car.id, weatherLights);
    core.setControls(car.id, PARKED);
    dynamics.add(car.id, { tier, motion, tuning: bodyTuning(definition, car.tuning), group: COLLISION.vehicle, mask: ALL,
      terrainMask: COLLISION.city, exitMask: SOLIDS });
    car.state = stateOf(car);
  }
  for (const [i, car] of cars.entries()) {
    addCar(car);
    if (i > 0 && i % 3 === 1) lockDoors(car.id, true);
  }

  function removeRuntime(car) {
    const key = impostorKey(car);
    // A retired street-parked car far away stays as its slot's impostor; the next slot pass keeps or fades it.
    if (car.parkedSlot && impostors?.has(key)) {
      slotGhosts.add(key);
      if (ghostView) ghostView.pending = true;
    } else impostors?.hide(key, { fade: false });
    dynamics.remove(car.id);
    core.remove(car.id);
    car.visual?.dispose();
    car.visual = null;
  }

  // Why a street-parked car left the vehicle table (the parking layer reads it: a theft empties the slot, a quick load does not).
  const parkedGone = new Map();
  function forget(car, reason = 'removed') {
    if (car.parkedSlot) {
      parkedGone.set(car.id, reason);
      if (parkedGone.size > 256) parkedGone.delete(parkedGone.keys().next().value);
    }
    endOccupantExits(car.id);
    if (carjack.state?.id === car.id) carjack.abort();
    if (carEntry.action?.id === car.id) {
      if (interaction.id === car.id) carEntry.cancel(); // the seated player is released below with the car
      else abortEntry();
    }
    interaction.forget(car.id);
    removeRuntime(car);
    lookup.delete(car.id);
    movingPanels.delete(car.id);
    cars.splice(cars.indexOf(car), 1);
    if (ownedId === car.id) ownedId = undefined;
    emit('vehicle:removed', { id: car.id });
  }

  function recover(car) {
    const state = dynamics.state(car.id);
    if (state.destroyed || state.engineFire || upY(state) >= 0.75 || !stopped(state)) return false;
    const [x, y, z] = state.position;
    const floor = physics.raycast([x, y + 1, z], [x, y - 2, z], { mask: COLLISION.city });
    if (!floor || floor.normal[1] < 0.85) return false;
    const yaw = heading(state.quaternion);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const at = new THREE.Vector3().fromArray(floor.point);
    const world = (x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(q).add(at).toArray();
    const ignore = dynamics.body(car.id);
    const { definition } = modelFor(car.id);
    const [halfWidth, , halfLength] = definition.dynamics.chassisSizeM.map(value => value / 2);
    for (const height of [0.35, definition.dimensionsM[1] * 0.77]) {
      for (const lateral of [-halfWidth, 0, halfWidth]) {
        if (physics.raycast(world(lateral, height, -halfLength), world(lateral, height, halfLength),
          { mask: ALL, ignore, skipBackfaces: false })) return false;
      }
      for (const longitudinal of [-halfLength, 0, halfLength]) {
        if (physics.raycast(world(-halfWidth, height, longitudinal), world(halfWidth, height, longitudinal),
          { mask: ALL, ignore, skipBackfaces: false })) return false;
      }
    }
    const center = at.add(new THREE.Vector3(...definition.dynamics.centerM).applyQuaternion(q)).toArray();
    physics.hold(ignore, { position: center, quaternion: q.toArray() });
    physics.release(ignore, [0, 0, 0], [0, 0, 0]);
    car.state = stateOf(car);
    car.dirty = true;
    emit('vehicle:recovered', { id: car.id, position: floor.point });
    return true;
  }

  let ambientEntry = () => null;
  function nearby(from, ride = false) {
    let best;
    for (const car of cars) {
      if (car.ephemeral) continue;
      const state = car.state;
      const speed = Math.hypot(state.linear[0], state.linear[2]);
      // B11: an upright animated car rolling at up to a sprint can be boarded on the run (a lone driver can be pulled
      // out on the move); a faster one is still offered, as too fast. Other moving cars keep the B1 rules.
      const occupied = car.ambient && car.driver;
      const rolling = !stopped(state);
      const runnable = rolling && speed <= ENTER_MAX * 2.5 && upY(state) >= 0.75 && animatedCar(car.id) &&
        (!occupied || trafficSeats(car).length === 1);
      if (!runnable && speed > CARJACK_SPEED) continue;
      const reach = runnable ? 2.45 + Math.min(2.6, speed * 0.6) : 2.45;
      if (Math.hypot(state.position[0] - from[0], state.position[2] - from[2]) > reach + 2.55) continue;
      const refusal = entryRefusal(state);
      if (ride && (occupied || rolling)) continue;
      const parts = core.state(car.id).parts;
      const { driver, passenger, seats } = modelFor(car.id);
      // an occupied car: any occupied seat's door pulls that occupant out (B1); the others get out on their own
      const candidates = occupied ? trafficSeats(car).map(id => seats.find(seat => seat.id === id)) :
        seats.filter(seat => ride ? seat !== driver : !seat.requiresFrontSeatFolded);
      for (const seat of candidates) {
        const anchor = dynamics.seatPose(car.id, seat.id);
        const locked = parts[anchor.door].locked;
        // moving: no break-in on the run; an empty car is boarded on the run only at the wheel (the driver's door: a
        // runner wants to drive it, and a rear door would leave it driverless with the player in the back)
        const moving = runnable && !locked && !refusal && (occupied || seat === driver);
        if (!occupied && !locked && !refusal && !moving && (rolling || upY(state) < 0.75)) continue;
        if (rolling && locked && speed > CARJACK_SPEED) continue;
        const distance = Math.hypot(...anchor.entry.map((value, i) => value - from[i]));
        if (distance > (moving ? reach : 2.45) || distance >= (best?.distance ?? Infinity)) continue;
        // on the run the sight line goes to the door side's exit point (from behind the car it clears the body; from the
        // far side it does not, so the run-up never cuts through the car)
        const sight = moving ? anchor.exit : anchor.entry;
        if (physics.raycast([from[0], from[1] + 0.66, from[2]],
          [sight[0], sight[1] + 0.66, sight[2]],
          { mask: SOLIDS, skipBackfaces: false })) continue;
        // a pulled rear occupant leaves the attacker outside (no claim); the front passenger's door leads to the wheel
        const claimSeat = occupied && seat !== driver && seat !== passenger ? null :
          !ride && (seat === passenger || occupied) ? driver.id : seat.id;
        best = { vehicleId: car.id, seat: seat.id, claimSeat, distance, occupied, locked, refusal, ...anchor,
          moving, speed, tooFast: moving && speed > ENTER_MAX };
      }
    }
    return best;
  }

  let selectedEntry;
  const carjack = createCarjack({
    unlock({ id, door }) {
      lockDoors(id, false, true);
      if (lookup.get(id)) lookup.get(id).brokenIn = true;
      emit('vehicle:break-in', { id, door, position: dynamics.state(id).position });
      parking.brokeIn(id, parkClock, { byPlayer: true });
    },
    opened({ id, door }) { core.setPart(id, door, 1); },
    eject({ id, animated, moving }) {
      const car = lookup.get(id);
      // B11: the driver pulled out on the move takes their foot off: the car coasts on until the attacker has the wheel
      if (moving) core.setControls(id, COAST_ON);
      const model = modelFor(id);
      const target = selectedEntry?.vehicleId === id ? selectedEntry.seat : model.driver.id;
      const others = trafficSeats(car).filter(seat => seat !== target);
      const passenger = car.traffic.passenger ? dynamics.seatPose(id, model.passenger.id).exit : null;
      const look = seatLook(car, target);
      car.ambient = false;
      car.driver = false;
      // Animated: the dragged-out occupant is still a puppet; the pedestrian takes over where it lands
      // (vehicle:carjack-landed). The others climb out through their own doors (vehicle:occupant-landed); any without a
      // free puppet get out unseen and run from their seat's exit (flee).
      const pulled = Boolean(animated && carEntry.victim);
      const unseen = pulled ? startOccupantExits(id, others) : others;
      const detail = { id, seat: target, position: car.state.position, exit: dynamics.seatPose(id, target).exit, passenger,
        flee: unseen.map(seat => dynamics.seatPose(id, seat).exit), police: car.traffic.role === 'police',
        fight: car.traffic.paint < 0.26, animated: pulled, look };
      if (detail.animated) pendingLanding = detail;
      emit('vehicle:carjacked', detail);
    },
    takeSeat({ id }) {
      // a pulled rear occupant: the carjack ends with the attacker outside the emptied car
      if (!selectedEntry.claimSeat) return true;
      const anchor = dynamics.seatPose(id, selectedEntry.seat);
      return interaction.toggle(doorPose().position, { ...selectedEntry, ...anchor });
    },
    cancel({ id, door, animated }) {
      if (lookup.has(id) && modelFor(id).doors.includes(door)) core.setPart(id, door, 0);
      hiddenSeats.delete(id);
      if (animated && carEntry.active && !interaction.id) {
        const action = carEntry.cancel();
        const at = carEntry.actor;
        if (at && action) {
          const p = [0, 0, 0], q = [0, 0, 0, 1];
          at.placement(p, q);
          standPlayer(p, at.yaw);
        } else standPlayer(doorPose().position, player.facing);
        landVictim();
      }
      message('Entry interrupted.');
    },
  });
  let pendingLanding = null;
  /** Animated carjack: walk to the door, pull the occupant out (a puppet plays the victim), then chain into the entry. */
  function startJack(entry, start) {
    const car = lookup.get(entry.vehicleId);
    player.setSeated(true);
    const chain = Boolean(entry.claimSeat);
    const ok = carEntry.jack({ id: car.id, modelId: car.modelId, entrySeat: entry.seat, claimSeat: entry.claimSeat ?? entry.seat, start,
      occupant: entry.occupied ? { look: seatLook(car, entry.seat) } : null,
      ready: () => carjack.ready,
      onPull: () => { if (entry.occupied) hideSeat(car.id, entry.seat); },
      onRelease: () => carjack.release(),
      onPulled: () => carjack.seat(),
      onVictimDone: at => landVictim(at),
      chain,
      // B11: run alongside a moving car; it may get away (the driver floored it) or a wall may cut the run-up short
      moving: Boolean(entry.moving), blocked: runBlocked,
      onAbort(at, yaw, velocity, reason) {
        const shook = jackShake === 'floor';
        standPlayer(groundAt(at), yaw, velocity);
        carjack.abort();
        if (jackShake) {
          shaken.set(car.id, { t: 0, reaction: jackShake, steered: false });
          emit('vehicle:jack-shaken', { vehicleId: car.id, reaction: jackShake });
        }
        message(reason === 'blocked' ? 'Couldn’t reach the door.' : shook ? 'They floored it.' : 'It got away.');
        emit('vehicle:transfer-done', { vehicleId: car.id, kind: 'jack', aborted: reason });
      },
      onDone(at, yaw) {
        standPlayer([at[0], start.position[1], at[2]], yaw);
        emit('vehicle:transfer-done', { vehicleId: car.id, kind: 'jack' });
      },
    });
    if (!ok) standPlayer(start.position, start.yaw);
    return ok;
  }
  /** The dragged-out occupant hands over to a pedestrian where the puppet stands (or at the seat exit when it never got that far). */
  function landVictim(at = null) {
    const detail = pendingLanding;
    pendingLanding = null;
    if (!detail) return;
    hiddenSeats.delete(detail.id);
    emit('vehicle:carjack-landed', { ...detail, exit: at ?? detail.exit });
  }

  function attachTraffic(actor, tier, paint) {
    const existing = lookup.get(actor.id);
    if (existing) {
      if (!existing.ambient) return false;
      if (existing.state.tier !== tier) {
        dynamics.setTier(existing.id, tier);
        existing.state = stateOf(existing);
      }
      return true;
    }
    const { x, y = 0, z, yaw, pitch = 0 } = actor.pose;
    const car = { id: actor.id, modelId: trafficModel(actor), paint, position: [x, y, z], yaw,
      ambient: true, driver: true, traffic: actor };
    lookup.set(car.id, car);
    cars.push(car);
    const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ')).toArray();
    addCar(car, tier, { position: car.position, quaternion,
      linear: [Math.sin(yaw) * actor.speed, -Math.sin(pitch) * actor.speed, Math.cos(yaw) * actor.speed] });
    const parkedDamage = retired.get(car.id);
    if (parkedDamage) {
      retired.delete(car.id);
      dynamics.setBodyDamage(car.id, parkedDamage.dynamics.damage);
      car.impacts = parkedDamage.impacts;
      car.replayDamage = parkedDamage.replayDamage;
      car.state = stateOf(car, parkedDamage.stage);
      emit('vehicle:engine-stage', { id: car.id, stage: car.state.engineStage });
    }
    core.start(car.id);
    return true;
  }

  function parkedSlots() {
    return slots.map(({ slot, anchor: [x, , z] }) => ({ slot, position: { x, z },
      occupied: cars.some(car => Math.hypot(car.state.position[0] - x, car.state.position[2] - z) < REFILL_CLEARANCE) }));
  }

  function isParkedTarget(car, loadedOnly) {
    if (!car?.state || car.mission || car.ambient || car.kept || car.driver || car.id === ownCar || car.id === ownedId ||
        interaction.id === car.id || carjack.state?.id === car.id) return false;
    const { state } = car;
    if (loadedOnly && city.isLoaded?.({ x: state.position[0], z: state.position[2] }) === false) return false;
    return !state.destroyed && !state.engineFire && state.engineStage === 'clean' && stopped(state) && upY(state) >= 0.75 &&
      WHEEL_NAMES.every(wheel => state.tires[wheel].state === 'intact');
  }

  function parkedInfo(car) {
    if (!isParkedTarget(car, true)) return null;
    const { state } = car;
    const model = modelFor(car.id);
    const seat = dynamics.seatPose(car.id, model.driver.id);
    return { id: car.id, lane: car.lane, modelId: car.modelId, paint: car.paint, position: { x: state.position[0], z: state.position[2] },
      yaw: heading(state.quaternion), door: { x: seat.entry[0], z: seat.entry[2] }, exit: { x: seat.exit[0], z: seat.exit[2] },
      doorName: model.driver.door };
  }

  function abandonTraffic(actor) {
    const car = lookup.get(actor.id);
    if (!car?.ambient) return;
    car.ambient = false;
    car.driver = false;
    core.setControls(car.id, PARKED);
    core.stop(car.id);
    const model = modelFor(car.id);
    emit('vehicle:abandoned', { id: car.id, position: car.state.position, exit: dynamics.seatPose(car.id, model.driver.id).exit,
      passenger: actor.passenger ? dynamics.seatPose(car.id, model.passenger.id).exit : null,
      rear: trafficRear(actor) ? dynamics.seatPose(car.id, trafficRear(actor)).exit : null, police: actor.role === 'police' });
  }

  const deflating = state => WHEEL_NAMES.some(wheel => state.tires[wheel].state === 'punctured');

  function refresh() {
    for (const car of cars) {
      const old = car.state;
      if (old.tier === 'minimal' && !car.dirty && !deflating(old)) continue;
      car.state = stateOf(car);
      car.dirty ||= old.position.some((value, i) => value !== car.state.position[i]) ||
        old.quaternion.some((value, i) => value !== car.state.quaternion[i]) || car.id === interaction.id ||
        WHEEL_NAMES.some(wheel => old.tires[wheel].radiusScale !== car.state.tires[wheel].radiusScale);
    }
  }

  function damage(id, hit, amount, { destroy = false, tireDamage } = {}) {
    const car = lookup.get(id);
    if (!car || car.state.destroyed) return false;
    if (hit.surface === 'tire') {
      const wheel = hit.wheel ?? dynamics.wheelAt(id, hit.point);
      if (wheel) {
        dynamics.damageTire(id, wheel, { amount: tireDamage, point: hit.point, cause: 'shot' });
        car.state = stateOf(car);
        car.dirty = true;
        return true;
      }
      return false;
    }
    return damageBodies([{ id, hit, amount, destroy }]);
  }

  function damageBodies(hits) {
    let damaged = false;
    for (const { id, hit, amount, destroy, cause = destroy ? 'explosion' : 'shot' } of hits) {
      if (!lookup.has(id)) continue;
      const { point, localPoint } = hit;
      damaged = dynamics.damageBody(id, { point, localPoint, amount, destroy, cause }) || damaged;
    }
    return damaged;
  }

  const checkpoint = createDrivingCheckpoint({
    timeWeather, activities,
    ownership: {
      get: () => ownedId,
      set(id) { ownedId = id; },
    },
    seed: city.seed, core, dynamics, player, interaction, cars, retired, inventory: () => inventory, economy, kerbSlots: true,
    fireFuses: () => fireFuses?.(),
    provision(car) {
      serial = Math.max(serial, Number(/^aster-(\d+)$/.exec(car.id)?.[1] ?? 0));
      const existing = lookup.get(car.id);
      if (existing) {
        const { modelId, paint, ambient, driver } = existing;
        if (modelId === car.modelId && paint === (car.paint ?? paint) && !ambient) return null;
        const replaced = modelId !== car.modelId || paint !== (car.paint ?? paint);
        if (replaced) {
          removeRuntime(existing);
          Object.assign(existing, { modelId: car.modelId, paint: car.paint ?? paint });
          addCar(existing);
        }
        existing.ambient = false;
        existing.driver = false;
        return () => {
          if (replaced) {
            removeRuntime(existing);
            Object.assign(existing, { modelId, paint });
            addCar(existing);
          }
          Object.assign(existing, { ambient, driver });
        };
      }
      if (serviceForVehicle(car.id)) car.mission = true;
      lookup.set(car.id, car);
      cars.push(car);
      addCar(car);
      return () => forget(car);
    },
    refreshed(stages) {
      input.setDriving(Boolean(interaction.id));
      syncMasks();
      movingPanels.clear();
      for (const car of cars) {
        const { parts } = core.state(car.id);
        if (Object.values(parts).some(part => !part.locked && part.fraction !== part.target)) movingPanels.add(car.id);
        car.state = stateOf(car, stages?.get(car.id)?.stage ?? (stages ? 'clean' : undefined));
        car.dirty = true;
      }
    },
    restored(ids, stages, slotted = new Map()) {
      carjack.clear();
      syncRider();
      models.clearDebris();
      retired.clear();
      for (const car of [...cars]) {
        if (ids.has(car.id)) {
          car.lost = false;
          car.impacts?.clear();
          car.replayDamage = undefined;
          car.visual?.resetDamage();
          if (!car.lane) {
            emit('vehicle:traffic-restored', { id: car.id });
            car.traffic = null;
          }
          Object.assign(car, slotted.get(car.id) ?? { lane: undefined, slot: undefined });
        } else if (!car.ambient) forget(car, 'restore');
      }
      parking.reset();
      emit('city:quick-load', { stages });
    },
  });

  function partTarget(from, cargoOnly = false) {
    let best;
    for (const car of cars) {
      const { state } = car;
      if (car.ambient || entryRefusal(state) || upY(state) < 0.75 ||
          Math.hypot(state.position[0] - from[0], state.position[2] - from[2]) > 5) continue;
      const { definition, anchors } = modelFor(car.id);
      const entries = cargoOnly ? [[definition.cargo.part, anchors[definition.cargo.part]]] : Object.entries(anchors);
      const q = new THREE.Quaternion().fromArray(state.quaternion);
      for (const [part, local] of entries) {
        const point = new THREE.Vector3().fromArray(local).applyQuaternion(q)
          .add(new THREE.Vector3().fromArray(state.position));
        const distance = Math.hypot(point.x - from[0], point.y - from[1], point.z - from[2]);
        if (distance > 1.65 || distance >= (best?.distance ?? Infinity)) continue;
        if (physics.raycast([from[0], from[1] + 0.55, from[2]], [point.x, point.y + 0.55, point.z],
          { mask: SOLIDS, skipBackfaces: false })) continue;
        best = { id: car.id, part, distance, kind: definition.parts[part].kind };
      }
    }
    return best;
  }

  function setPanel(id, part, fraction) {
    const car = lookup.get(id);
    if (!car || car.ambient || entryRefusal(car.state) || upY(car.state) < 0.75) return false;
    const changed = core.setPart(id, part, fraction);
    if (changed) {
      movingPanels.add(id);
      invalidate();
    }
    return changed;
  }

  function cargoAction(take, target) {
    if (!target) return { ok: false, reason: 'Stand behind the vehicle to reach its cargo hold.' };
    const result = transferCargo(core, target.id, inventory, take);
    if (result.ok) {
      const car = lookup.get(target.id);
      car.state = stateOf(car);
      car.dirty = true;
      movingPanels.add(car.id); // Advance dynamics so Cannon picks up the new payload.
      message(`${take ? 'Took' : 'Stored'} ${result.rounds} rounds.`);
    } else message(result.reason === 'full' || result.reason === 'too-large' ? 'The cargo hold has no room for that box.' : result.reason);
    invalidate();
    return result;
  }

  if (test) {
    let sequence = 1_000_000;
    test.vehicles = {
      spawn(at, { yaw = 0, locked = false, modelId = DEFAULT_MODEL, tuning, paint = '#396c6b' } = {}) {
        vehicleModel(modelId);
        let id;
        do { id = `traffic-${++sequence}`; } while (lookup.has(id));
        const car = { id, position: at, yaw, modelId, paint, tuning };
        lookup.set(car.id, car);
        cars.push(car);
        addCar(car, 'low');
        if (locked) lockDoors(car.id, true);
        return car.id;
      },
      remove(id) { if (lookup.has(id)) forget(lookup.get(id)); },
      /** Fixture yards: removes the city's own standing cars (kerb parking, refills, district cars) inside the box [minX, minZ, maxX, maxZ],
       *  never the seated player's car, ambient traffic (the life module's) or an id in `keep`; the ids removed. */
      clearArea([minX, minZ, maxX, maxZ], keep = []) {
        const inside = ({ state }) => state && state.position[0] >= minX && state.position[0] <= maxX && state.position[2] >= minZ && state.position[2] <= maxZ;
        const ids = cars.filter(car => !car.ambient && interaction.id !== car.id && !keep.includes(car.id) && inside(car)).map(car => car.id);
        for (const id of ids) forget(lookup.get(id), 'scenario');
        return ids;
      },
      entry(id, seat = modelFor(id).driver.id) { return dynamics.seatPose(id, seat); },
      partPoint(id, part) {
        const { position: at, quaternion } = dynamics.state(id);
        return new THREE.Vector3().fromArray(modelFor(id).anchors[part]).applyQuaternion(new THREE.Quaternion().fromArray(quaternion))
          .add(new THREE.Vector3().fromArray(at)).toArray();
      },
      setPart: setPanel,
      damageDebris: () => models.debrisCount,
      materials: () => carMaterials ? { ...carMaterials.materials.stats, quality: carMaterials.materials.quality, busy: carMaterials.materials.busy } : null,
      partCentres(id, names) { return (lookup.get(id)?.visual ?? ambientVisuals.get(id))?.partCentres(names); },
      dentField(id) { return (lookup.get(id)?.visual ?? ambientVisuals.get(id))?.dentField(); },
      setControls(id, controls) { core.setControls(id, controls); },
      /** B11 smokes: hold an empty car at `mps` along its heading until the player drives it (0 stops holding). */
      cruise(id, mps) {
        if (!(mps > 0)) { cruise.delete(id); return; }
        cruise.set(id, mps);
        core.setControls(id, COAST_ON); // brakes off: the wheels roll with the held speed
      },
      /** B11: the NPC driver's reaction to a moving carjack, 'floor' or 'coast' (null: the per-car default). */
      jackReaction(kind) { jackReactionOverride = kind === 'floor' || kind === 'coast' ? kind : null; },
      // Test photography: hide a car's model so the struck car's flank can be seen behind it. Physics and damage are untouched.
      setHidden(id, hidden) {
        const root = (lookup.get(id)?.visual ?? ambientVisuals.get(id))?.root;
        if (root) root.visible = !hidden;
        invalidate();
      },
      /** Where a car's model is drawn (its own, or the ambient one life draws), or null when it has none. */
      drawnAt(id) { return (lookup.get(id)?.visual ?? ambientVisuals.get(id))?.root?.getWorldPosition(new THREE.Vector3()).toArray() ?? null; },
      visualLod(id) { return (lookup.get(id)?.visual ?? ambientVisuals.get(id))?.lod ?? null; },
      visualStats(id) { return (lookup.get(id)?.visual ?? ambientVisuals.get(id))?.damageStats; },
      scratchInfo: id => (lookup.get(id)?.visual ?? ambientVisuals.get(id))?.scratchStats ?? null,
      scratchPool: () => models.scratchPool ?? null,
      // Test: stroke a car's paint by hand (the respray / repair proof); the dynamics event paints it and records it.
      scratchAdd: (id, strokes) => dynamics.addScratches(id, strokes),
      impactDamage(id, amount, localPoint, wheel) {
        const car = lookup.get(id);
        const state = dynamics.state(id);
        const q = new THREE.Quaternion().fromArray(state.quaternion);
        const center = new THREE.Vector3().fromArray(state.position);
        if (wheel) {
          const hub = state.wheels[WHEEL_NAMES.indexOf(wheel)].position;
          localPoint = new THREE.Vector3().fromArray(hub).sub(center).applyQuaternion(q.clone().invert()).toArray();
        }
        const point = new THREE.Vector3().fromArray(localPoint).applyQuaternion(q).add(center).toArray();
        const started = performance.now();
        damage(id, { point, localPoint }, amount);
        return { ms: performance.now() - started, visual: car.visual?.damageStats };
      },
      setDamageStage(id, stage) {
        const car = lookup.get(id);
        if (!car || !Object.hasOwn(DAMAGE_STAGES, stage) || car.state.destroyed) {
          throw new RangeError('Expected a live vehicle and a stage of clean, light, dark or fire');
        }
        const { health, zones } = car.state;
        dynamics.setBodyDamage(id, { health, zones, engine: DAMAGE_STAGES[stage] });
        refreshDamage(car);
        if (stage === 'fire') vehicleEvent('vehicle:engine-fire', { id, point: car.state.position, cause: 'fixture' });
        return car.state;
      },
      cargo(id, take) {
        const target = !interaction.id && partTarget(player.getPose().position, true);
        return cargoAction(take, target && target.id === id ? target : null);
      },
      pose(id, motion) {
        const snapshot = dynamics.capture();
        const saved = snapshot.vehicles.find(car => car.id === id);
        Object.assign(saved.motion, motion);
        dynamics.prepareRestore(snapshot).commit();
        const car = lookup.get(id);
        car.state = stateOf(car);
        car.dirty = true;
        syncMasks();
      },
      flatTire(id, wheel) {
        const snapshot = dynamics.capture();
        const saved = snapshot.vehicles.find(car => car.id === id);
        const { deflateSeconds, punctureAmount } = saved.tuning.tireDamage;
        saved.tires[WHEEL_NAMES.indexOf(wheel)] = {
          state: 'flat', damage: punctureAmount, deflateSeconds, flatDriveSeconds: 0,
        };
        dynamics.prepareRestore(snapshot).commit();
        const car = lookup.get(id);
        car.state = stateOf(car);
        car.dirty = true;
        syncMasks();
        vehicleEvent('vehicle:tire-flat', { id, wheel, ...car.state.tires[wheel], amount: 0, point: null, cause: 'scenario' });
      },
      read(id) {
        const car = lookup.get(id);
        const state = car && core.state(id);
        return car && { ...stateOf(car), ambient: Boolean(car.ambient), driver: Boolean(car.driver), lod: car.lodLevel === 'impostor' ? 'impostor' : car.visual?.lod, impostorBlock: impostorBlock(car),
          visual: drawnVisual(car),
          physicalMassKg: dynamics.body(id)?.mass,
          parts: state.parts, cargo: core.cargoState(id), running: state.running, controls: state.controls,
          locked: modelFor(id).doors.every(door => state.parts[door].locked) };
      },
      tireVisualScale(id, wheel) {
        const car = lookup.get(id);
        if (!car) return undefined;
        const root = car?.visual?.root;
        return modelFor(id).definition.schema === 1 ? root?.getObjectByName(`Wheel_${wheel}__Rubber_Tire`)?.scale.x :
          root?.getObjectByName(`Tire_${wheel}`)?.scale.y;
      },
    };
  }

  // Test probe: whether the car's model is in the drawn scene graph and where its root was last drawn (the batched parts
  // are drawn from the root's world matrix, so a root left behind draws the car where it was, not under the driver).
  function drawnVisual(car) {
    const root = car.visual?.root;
    if (!root) return null;
    let shown = true;
    for (let node = root; node; node = node.parent) shown &&= node.visible;
    let inScene = false;
    for (let node = root; node; node = node.parent) if (node === scene) inScene = true;
    const e = root.matrixWorld.elements;
    return { shown, inScene, lod: car.visual.lod, drawnAt: [e[12], e[13], e[14]], walked: root.matrixWorldAutoUpdate };
  }

  // A car is drawn as its impostor only when the bake shows it as it is: at rest, no dents, panels shut, windows whole.
  // `impostorBlock` names why a car may not be its impostor (null when it may).
  function impostorBlock(car) {
    if (!impostors) return 'no renderer';
    if (PROCEDURAL.has(car.modelId)) return 'procedural'; // drawn by the bus fleet, which has its own far levels
    if (car.brokenIn) return 'broken in';
    if (car.impacts?.size > 0 || car.replayDamage) return 'dented';
    if (movingPanels.has(car.id)) return 'panel moving';
    if (car.state.engineStage !== 'clean') return `engine ${car.state.engineStage}`;
    if (hasChassisDamage(car.state)) return 'chassis damage';
    if (!stopped(car.state)) return 'moving';
    if (carjack.state?.id === car.id || interaction.id === car.id) return 'in use';
    return null;
  }
  const impostorFits = car => impostorBlock(car) === null;

  // Occupied kerb slots past the parking radius hold no car; their cars are impostors straight from the slot plan, keyed by the
  // slot so the car that later materialises there takes the same instance over. Damaged slots are left out (no faithful bake).
  function updateSlotGhosts(observer, quality) {
    if (!impostors) return;
    const lod = CAR_LOD[quality] ?? CAR_LOD.HIGH;
    const moved = !ghostView || ghostView.quality !== quality || Math.hypot(observer.x - ghostView.x, observer.z - ghostView.z) > 6;
    if (!moved && !ghostView.pending) return;
    const seen = new Set();
    let pending = false;
    for (const ghost of parking.farSlots(observer, lod.lod2 * 0.92, lod.view)) {
      const key = `slot:${ghost.slot}`;
      if (!impostors.show(key, ghost.modelId, ghost.paint, ghost.position, ghost.yaw, { now: lodClock })) {
        pending = true;
        if (!impostors.ready(ghost.modelId)) impostorsDue.add(ghost.modelId);
        continue;
      }
      seen.add(key);
    }
    for (const key of slotGhosts) if (!seen.has(key) && !liveSlotKeys.has(key)) impostors.hide(key, { now: lodClock });
    slotGhosts.clear();
    for (const key of seen) slotGhosts.add(key);
    ghostView = { x: observer.x, z: observer.z, quality, pending };
  }
  const liveSlotKeys = new Set();

  // Street parking (src/game/parking): the manager turns slots near the viewer into real cars through this host.
  let parkClock = 0;
  // The slot's district picks the table: wealthy districts park more sports cars (catalog parkingWeights).
  const parkingPick = (random, slot) => ({ modelId: chooseModel(parkingWeights(slot?.district).filter(([id]) => id !== 'tolvan_box'), random()),
    paint: parkingPaints(random)[0] });
  // ?parking=off leaves the street empty (before/after comparisons); the legacy kerb cars stay.
  const streetParking = !(typeof location !== 'undefined' && new URLSearchParams(location.search).get('parking') === 'off');
  const parking = createParking({
    seed: city.seed,
    pick: parkingPick,
    // An exclusion (a transit stop) rebakes the kerb slots; with the street parking off there are none to rebake. The rebake
    // used to register the whole kerb plan anyway, and the street filled with parked cars on a ?parking=off page.
    rebake: streetParking ? exclusions => kerbSlots(city, exclusions) : undefined,
    host: {
      emit,
      curbLane: lane => curbLanes.add(lane),
      loaded: (x, z) => city.isLoaded?.({ x, z }) !== false,
      // Something already stands there: a legacy kerb car, traffic, the player's own car, or the player.
      blocked([x, , z]) {
        const [px, , pz] = player.getPose().position;
        if (Math.hypot(px - x, pz - z) < 2.4) return true;
        return cars.some(car => car.state && Math.hypot(car.state.position[0] - x, car.state.position[2] - z) < 3.4);
      },
      spawn({ slot, id: hint, modelId, paint, position, yaw, locked, damage }) {
        if (!vehicleModel(modelId)) return null;
        let id = hint && !lookup.has(hint) ? hint : null;
        if (!id) do id = `aster-${++serial}`; while (lookup.has(id));
        parkedGone.delete(id);
        const car = { id, lane: slot.lane, modelId, paint, position, yaw, parkedSlot: slot.id };
        lookup.set(id, car);
        cars.push(car);
        addCar(car);
        if (locked && !damage?.unlocked) lockDoors(id, true);
        if (damage?.unlocked) car.brokenIn = true;
        if (damage?.body) {
          dynamics.setBodyDamage(id, damage.body);
          car.impacts = damage.impacts;
          car.replayDamage = damage.replayDamage;
          car.state = stateOf(car, damage.stage);
        }
        car.dirty = true;
        return id;
      },
      inspect(id) {
        const car = lookup.get(id);
        if (!car) return { gone: parkedGone.get(id) ?? 'removed' };
        if (!car.state) return null;
        const { state } = car;
        return { position: state.position, destroyed: state.destroyed, upset: upY(state) < 0.75,
          occupied: interaction.id === id, driver: Boolean(car.driver) };
      },
      // Takes the car out of the world; returns its damage to keep (null when intact), or false when it cannot go right now.
      retire(id) {
        const car = lookup.get(id);
        if (!car) return null;
        if (interaction.id === id || carjack.state?.id === id || carEntry.action?.id === id || car.driver) return false;
        const damaged = hasChassisDamage(car.state) || car.state.engineStage !== 'clean' ||
          WHEEL_NAMES.some(wheel => car.state.tires[wheel].state !== 'intact');
        let snapshot = null;
        if (damaged || car.brokenIn) {
          const drive = dynamics.capture().vehicles.find(entry => entry.id === id);
          snapshot = { body: drive?.damage, stage: car.state.engineStage, impacts: car.impacts, replayDamage: car.replayDamage,
            unlocked: Boolean(car.brokenIn) };
        }
        forget(car, 'retired');
        return snapshot;
      },
      // The car is no longer a street-parked one (stolen, shoved out of its slot, entered): it becomes an ordinary vehicle.
      release(id) {
        const car = lookup.get(id);
        if (car) car.parkedSlot = undefined;
      },
      ownedCars() {
        const car = ownedId && lookup.get(ownedId);
        return car?.state ? [{ id: car.id, position: car.state.position, parked: interaction.id !== car.id && stopped(car.state) }] : [];
      },
      setLights(id, on) {
        const car = lookup.get(id);
        if (!car) return;
        core.setLights(id, on === null ? weatherLights : on);
        car.dirty = true;
        invalidate();
      },
    },
  });
  if (streetParking) {
    parking.registerSlots('kerb', kerbSlots(city));
    parking.registerSlots('lot', lotSlots(city));
  }

  /** The player sits somewhere that is not one of these cars (a bus or train seat, transit): no car interaction applies. */
  const riderElsewhere = () => player.isSeated && !interaction.id;

  return {
    toggle(ride = false) {
      if (carjack.state || carEntry.transferring || riderElsewhere()) return false;
      const from = player.getPose().position;
      if (!interaction.id) {
        // Shift is also sprint: Shift+F takes a passenger seat only where one is offered (a stopped car); otherwise it is
        // a plain F, so a sprint after a rolling car gets in at the wheel (B11)
        let first = nearby(from, ride);
        if (ride && !first) {
          ride = false;
          first = nearby(from);
        }
        const rail = !ride && ambientEntry(from, first?.distance ?? 2.45);
        if (rail && rail.speed > ENTER_MAX) return tooFast();
        if (rail && attachTraffic(rail.actor, 'low', rail.paint)) rail.actor.physics = 'low';
        const entry = rail ? nearby(from, ride) : first;
        if (!entry) return false;
        if (entry.refusal || entryRefusal(lookup.get(entry.vehicleId).state)) return interaction.toggle(from, entry);
        if (entry.tooFast) return tooFast();
        if (entry.occupied || entry.locked) {
          selectedEntry = entry;
          const animated = animatedCar(entry.vehicleId);
          const body = doorPose();
          const start = { position: player.getPose().position, yaw: player.facing, velocity: body.velocity };
          const speed = lookup.get(entry.vehicleId).state.speed;
          if (carjack.begin({ id: entry.vehicleId, door: entry.door, occupied: entry.occupied, locked: entry.locked,
            speed, animated, moving: entry.moving, limit: ENTER_MAX })) {
            if (animated && !startJack(entry, start)) carjack.abort();
            // a moving car's driver sees the carjacker coming: floors it or rolls on (B11); a stopped one stays put
            const reaction = entry.moving && carjack.state ? jackReaction(entry.vehicleId) : null;
            jackShake = reaction;
            core.setControls(entry.vehicleId, reaction === 'floor' ? FLOOR_IT : reaction === 'coast' ? COAST_ON : PARKED);
            message(entry.locked ? 'Breaking the window…' : entry.seat === modelFor(entry.vehicleId).driver.id ? 'Pulling the driver out…' :
              'Pulling the passenger out…');
            // speed: the car's when the carjack began (on the run when it was still rolling then, B11)
            emit('vehicle:entry-started', { ...carjack.state, position: entry.position, speed });
            return true;
          }
          return false;
        }
        const changed = interaction.toggle(from, entry);
        if (changed) refresh();
        return changed;
      }
      // moving (B11): at walking or jogging pace F steps out on the move; faster, F held for a moment jumps out
      const current = lookup.get(interaction.id).state;
      const choice = exitChoice(Math.hypot(current.linear[0], current.linear[2]));
      if (choice !== 'exit' && animatedCar(interaction.id) && upY(current) >= 0.75) {
        if (choice === 'step') return stepOut();
        if (input.held) {
          bailHeld = { held: 0 };
          message('Hold F to jump out.');
          return false;
        }
      }
      const changed = interaction.toggle(from);
      if (changed) refresh();
      return changed;
    },
    /**
     * An NPC carjack near the player (B1): puppets play the thief and the traffic driver. pose() -> { x, y, z, yaw, pitch }
     * of the rail car when it has no physics body here; from: the criminal's [x, y, z] at the door. Returns true when the
     * scene plays (the caller hides the criminal and waits on onVictimLanded / onSeated), false for the timed fallback.
     */
    npcCarjack({ id, modelId, seatId = 'driver', pose, from, look = 0, ready, onVictimLanded, onSeated }) {
      const range = NPC_SCENE_RANGE[sceneQuality] ?? 0;
      const origin = lookup.get(interaction.id)?.state.position ?? player.getPose().position;
      const refuse = reason => { npcRefusal = reason; return false; };
      if (!puppets || !range) return refuse('tier');
      if (npcScenes.has(id) || carEntry.victim) return refuse('busy');
      if (Math.hypot(from[0] - origin[0], from[2] - origin[2]) > range) return refuse('far');
      const carState = () => {
        const car = lookup.get(id);
        if (car) return car.state;
        const p = pose();
        if (!p) return null;
        const pitch = p.pitch ?? 0, s = Math.sin(pitch / 2), c = Math.cos(pitch / 2);
        return { position: [p.x, p.y ?? 0, p.z], quaternion: [s * Math.cos(p.yaw / 2), c * Math.sin(p.yaw / 2), -s * Math.sin(p.yaw / 2), c * Math.cos(p.yaw / 2)] };
      };
      const state = carState();
      if (!state) return refuse('no-car');
      const scene = createNpcCarjack({ pool: puppets, modelId, seatId, carState,
        from: { position: [from[0], state.position[1], from[2]], yaw: Math.atan2(state.position[0] - from[0], state.position[2] - from[2]) },
        thiefLook: driverLook(`thief-${id}`), driverLook: occupantLook(id, seatId), ready,
        setDoor: (door, fraction) => { if (lookup.get(id)?.ambient && core.setPart(id, door, fraction)) movingPanels.add(id); },
        doorFraction: door => (lookup.has(id) ? doorFraction(id, door) : 0),
        onVictimLanded, onSeated });
      if (!scene) return refuse(puppets.ready < 2 ? 'puppets' : 'anchors');
      npcRefusal = null;
      hideSeat(id, seatId);
      npcScenes.set(id, { scene, seat: seatId });
      invalidate();
      return true;
    },
    cancelNpcCarjack: endNpcScene,

    get active() { return interaction.active || carjack.state !== null || carEntry.active || npcScenes.size > 0 || occupantExits.size > 0 ||
      movingPanels.size > 0 || models.debrisCount > 0 || shaken.size > 0 ||
      cars.some(car => !car.ambient && (isMoving(car.state) || deflating(car.state))); },
    get driving() { return interaction.id !== null; },
    get driver() { return interaction.id && interaction.seat === modelFor(interaction.id).driver.id; },
    get current() { return lookup.get(interaction.id)?.state; },
    identity(id = interaction.id) {
      const car = lookup.get(id);
      return car && { id: car.id, modelId: car.modelId, label: vehicleModel(car.modelId).label, paint: car.paint };
    },
    burstTire(id, wheel, point) {
      if (lookup.get(id)?.state.tires[wheel].state !== 'intact') return false;
      return dynamics.damageTire(id, wheel, { point, cause: 'spike-strip', burst: true }).state === 'flat';
    },
    holdActivityStart(hold) { activityBrake = hold; },
    passengerEntry(id) {
      const car = lookup.get(id);
      if (!car || entryRefusal(car.state)) return null;
      const { passenger } = modelFor(id);
      if (!passenger || car.state.occupants[passenger.id]) return null;
      return dynamics.seatPose(id, passenger.id).entry;
    },
    boardPassenger(id, rider) {
      if (!this.passengerEntry(id)) return null;
      const seat = modelFor(id).passenger.id;
      const boarded = dynamics.enter(id, rider, seat);
      if (!boarded.ok) return null;
      interaction.closeDoorLater(id, boarded.door);
      refresh();
      return boarded;
    },
    passengerPose(id, rider) {
      const car = lookup.get(id);
      if (!car) return null;
      const seat = modelFor(id).passenger.id;
      return car.state.occupants[seat] === rider ? dynamics.seatPose(id, seat) : null;
    },
    dropPassenger(id, rider, forced = false) {
      if (!lookup.has(id)) return null;
      if (forced) {
        dynamics.releaseOccupant(id, rider);
        refresh();
        return null;
      }
      const exited = dynamics.exit(id, rider);
      if (!exited.ok) return null;
      interaction.closeDoorLater(id, modelFor(id).passenger.door);
      refresh();
      return exited;
    },
    get impacts() { return activeImpacts; },
    get spectating() { return riderElsewhere(); },
    get target() {
      const current = lookup.get(interaction.id)?.state;
      return current ? position.fromArray(current.position) : player.visual;
    },
    get heading() { return heading(lookup.get(interaction.id).state.quaternion); },
    get combatCars() { return cars.map(car => car.state); },
    combatCar: id => lookup.get(id)?.state,
    get obstacles() { return cars.filter(car => !car.ambient).map(car => car.state); },
    get curbLanes() { return curbLanes; },
    parking,
    get parkingBusy() { return parking.busy; },
    trafficIdAvailable: id => !lookup.has(id),
    replayVehicles(visit) {
      for (const car of cars) {
        if (car.visual) visit(car.id, car.visual, car.replayDamage, car.driver || car.id === interaction.id);
      }
      for (const visual of ambientVisuals.values()) {
        const car = lookup.get(visual.id);
        if (!car?.visual) visit(visual.id, visual, car?.replayDamage, visual.replayOccupied);
      }
    },
    get replayDebris() { return models.debrisRoot.children; },
    createReplayModel(modelId, paint, parent, onReady, quality) {
      return models.create(modelId, paint, parent, onReady, quality, undefined, true);
    },
    get carjack() { return carjack.state; },
    interruptEntry() {
      if (carjack.abort()) return;
      // a hit before the seat contact sends an animated entry back out on foot
      if (carEntry.kind === 'enter' && !carEntry.contact && interaction.id === carEntry.action.id) abortEntry('Entry interrupted.');
    },
    get transfer() { return carEntry.debug(); },
    seatHidden: (id, seat) => Boolean(hiddenSeats.get(id)?.has(seat)),
    recover(id = interaction.id) {
      if (riderElsewhere()) return false;
      const [x, , z] = player.getPose().position;
      const car = id ? lookup.get(id) : cars.find(car => !car.ambient && upY(car.state) < 0.75 &&
        Math.hypot(car.state.position[0] - x, car.state.position[2] - z) < 4);
      if (!car || upY(car.state) >= 0.75) return false;
      const recovered = recover(car);
      if (!id || id === interaction.id) message(recovered ? 'Vehicle upright.' : 'Wait for the vehicle to settle in a clear spot.');
      return recovered;
    },
    setAmbientEntry(find) { ambientEntry = find; },
    makeAmbientModel(modelId, paint, id, quality) {
      const visual = models.create(modelId, paint, scene, invalidate, quality, () => lookup.get(id)?.impacts, false, id);
      if (id === undefined) return visual;
      ambientVisuals.set(id, visual);
      const dispose = visual.dispose;
      visual.dispose = () => {
        if (ambientVisuals.get(id) === visual) ambientVisuals.delete(id);
        dispose();
      };
      return visual;
    },
    /**
     * R4-3: starts fetching and parsing every model file the warm-up will stage, at the start of boot, so their downloads
     * overlap the boot's shader links instead of queueing behind them. The renderer caches each file's promise, so the later
     * `warmRoots` (after the first frames) finds them loaded. The staging generator it returns is not run.
     */
    prefetchModels(quality, signal) { models.warmRoots(quality, signal); },
    warmRoots(quality, signal, options) {
      const base = models.warmRoots(quality, signal, options);
      const stream = (async function* () {
        yield* base;
        if (!impostors || options?.phase === 'damage') return;
        await impostors.prepare(PARKING_WEIGHTS.map(([id]) => id));
        for (const mesh of impostors.meshes) yield mesh;
      }());
      stream.release = base.release;
      return stream;
    },
    /** Lets impostor bakes start (held through start-up, off the first frames). */
    releaseBakes() { impostors?.hold(false); },
    /** Far cars drawn as impostors: baked models, instances, draws and atlas bytes. */
    get impostors() { return impostors?.stats() ?? null; },
    impostorLayer: () => impostors,
    attachTraffic,
    abandonTraffic,
    detachTraffic(actor) {
      const car = lookup.get(actor.id);
      if (car?.ambient && carjack.state?.id === car.id) return false;
      if (car?.ambient && hasChassisDamage(car.state)) {
        const savedCore = core.capture().vehicles.find(entry => entry.id === car.id);
        const savedDrive = dynamics.capture().vehicles.find(entry => entry.id === car.id);
        retired.set(car.id, { id: car.id, paint: car.paint, core: savedCore, dynamics: savedDrive, stage: car.state.engineStage,
          impacts: car.impacts, replayDamage: car.replayDamage });
        if (retired.size > 16) retired.delete(retired.keys().next().value);
      }
      if (car?.ambient) forget(car);
      return true;
    },
    holdTraffic(actor) { return carjack.state?.id === actor.id; },
    // Ambient crime on parked, driverless cars. A parked car is a valid target while it is intact, stopped and nobody
    // (the player included) is using it.
    parkedTargets() { return cars.map(parkedInfo).filter(Boolean); },
    // The refill cap covers the original kerb pool, including cars in streamed-out tiles.
    parkedPopulation() {
      return cars.filter(car => car.slot < PARKED_SLOT_POOL && isParkedTarget(car, false)).map(car => car.id);
    },
    parkedTarget(id) { const car = lookup.get(id); return car ? parkedInfo(car) : null; },
    // The thief smashes the window: unlock without the player-facing break-in event (it would raise the player's wanted level).
    breakInParked(id) {
      if (!parkedInfo(lookup.get(id) ?? {})) return false;
      lockDoors(id, false, true);
      if (lookup.get(id)) lookup.get(id).brokenIn = true;
      parking.brokeIn(id, parkClock, { byPlayer: false });
      return true;
    },
    setParkedPart(id, part, fraction) {
      const car = lookup.get(id);
      if (!car || car.ambient || interaction.id === id) return false;
      const changed = core.setPart(id, part, fraction);
      if (changed) { movingPanels.add(id); car.dirty = true; invalidate(); }
      return changed;
    },
    // Kerb slots (the original parking spots). A slot is occupied while any car stands within the clearance radius.
    parkedSlots,
    kerbVehicleIds() { return cars.filter(car => car.slot !== undefined && !car.ambient).map(car => car.id); },
    // Parks a fresh car in a free kerb slot (ambient refill after one was driven off). Returns the new id or null.
    addParked(slot, { modelId, paint }) {
      const spot = slots[slot];
      if (!spot || !vehicleModel(modelId) || parkedSlots()[slot].occupied) return null;
      let id;
      do id = `aster-${++serial}`; while (lookup.has(id));
      const car = { id, lane: spot.lane, modelId, paint, slot, anchor: spot.anchor, ...placeParked(spot, modelId) };
      lookup.set(id, car);
      cars.push(car);
      addCar(car);
      if (serial % 3 === 1) lockDoors(id, true);
      return id;
    },
    // Removes the parked car so the traffic system can drive the same car away; returns what it needs to match it.
    takeParked(id) {
      const car = lookup.get(id);
      const info = car && parkedInfo(car);
      if (!info) return null;
      forget(car, 'taken');
      return info;
    },
    // Opens or closes a panel on a rail-or-physics traffic car (ambient crime carjacks).
    setTrafficPart(id, part, fraction) {
      const car = lookup.get(id);
      if (!car?.ambient) return false;
      const changed = core.setPart(id, part, fraction);
      if (changed) { movingPanels.add(id); invalidate(); }
      return changed;
    },
    trafficPose(actor) {
      const car = lookup.get(actor.id);
      if (!car) return null;
      const [x, y, z] = car.state.position;
      return { x, y, z, yaw: heading(car.state.quaternion), speed: car.state.speed };
    },
    trafficState: id => lookup.get(id)?.state,
    // Whether a car state's paint marks need its full mesh (visualLOD `marked`).
    marked,
    trafficCore: id => lookup.has(id) ? core.state(id) : null,
    controlTraffic(actor, controls) {
      if (!lookup.get(actor.id)?.ambient || carjack.state?.id === actor.id) return;
      const hold = shaken.get(actor.id);
      if (hold?.reaction === 'floor' && hold.t <= SHAKE_KEEP) {
        hold.steered = true;
        core.setControls(actor.id, { ...controls, throttle: 1, brake: 0, handbrake: false });
        return;
      }
      shaken.delete(actor.id);
      core.setControls(actor.id, controls);
    },
    fuelPort: id => createVehicleFuelPort(core, id),
    /** B10: a car's fuel store and refuelling it. The vehicle core refuses unless the engine is off, the car stands and the fuel flap is open. */
    fuel: {
      state(id) { const fuel = core.state(id).fuel; return { amountL: fuel.amountL, capacityL: fuel.capacityL, kind: fuel.kind }; },
      refill: (id, liters, kind) => core.refuel(id, liters, kind),
      /** Why the car cannot be refuelled right now ('engine-on', 'moving', 'flap-closed'), or null when it can. */
      blocked(id) {
        const s = core.state(id), flap = core.definition(id).fuelFlap;
        if (s.running) return 'engine-on';
        if (Math.abs(s.speed) > 0.1) return 'moving';
        return flap !== null && flap !== undefined && s.parts[flap].fraction < 0.8 ? 'flap-closed' : null;
      },
    },
    trace(from, to) {
      let hit = null;
      for (const car of cars) hit = nearestHit(hit, traceVehicle(from, to, car.state));
      return hit;
    },
    damage,
    damageBodies,
    /** C15 water: visits every car that has a physics body now: (id, body handle, model dynamics: centerM, chassisSizeM, ...). */
    forEachBody(visit) {
      for (const car of cars) {
        const handle = lookup.has(car.id) && dynamics.body(car.id);
        if (handle) visit(car.id, handle, vehicleModel(car.modelId).definition.dynamics);
      }
    },
    /** C15 water: water in the engine intake stops the engine (and keeps it stopped while it stays under). */
    stall(id, reason = 'water') { if (lookup.has(id) && core.state(id).running) core.stop(id, reason); },
    wreck(id, point) { return damage(id, { point, localPoint: [0, 1, 2], normal: [0, 1, 0] }, 1, { destroy: true }); },
    impulse(id, impulse, point) {
      const car = lookup.get(id);
      if (!car) return;
      if (!dynamics.body(id)) dynamics.setTier(id, 'low');
      physics.applyImpulse(dynamics.body(id), impulse, point);
      car.state = stateOf(car);
      car.dirty = true;
    },
    /**
     * The cars that can knock street furniture over, as smashables movers: the one the player drives and any car moving faster than a
     * walk within `radius` of `origin`. The list and the movers are reused between calls.
     */
    propMovers(origin, radius = 40) {
      propList.length = 0;
      for (const car of cars) {
        const state = car.state;
        if (!state || state.destroyed) continue;
        const owned = car.id === interaction.id;
        const speed = Math.hypot(state.linear[0], state.linear[2]);
        if (!owned && (speed < 1.5 || Math.hypot(state.position[0] - origin.x, state.position[2] - origin.z) > radius)) continue;
        let mover = propMovers.get(car.id);
        if (!mover) {
          const id = car.id;
          mover = { id, kind: 'vehicle', owner: 'npc', position: [0, 0, 0], velocity: [0, 0, 0], yaw: 0, half: [1, 2], height: 1.5, massKg: 1300,
            apply: (impulse, point) => { if (dynamics.body(id)) this.impulse(id, impulse, point); },
            crumple: hit => this.propImpact(id, hit) };
          propMovers.set(id, mover);
        }
        const [width, height, length] = modelFor(car.id).definition.dimensionsM;
        mover.owner = owned ? 'player' : 'npc';
        for (let i = 0; i < 3; i++) { mover.position[i] = state.position[i]; mover.velocity[i] = state.linear[i]; }
        mover.yaw = heading(state.quaternion);
        mover.half[0] = width / 2; mover.half[1] = length / 2;
        mover.height = height;
        mover.massKg = dynamics.body(car.id)?.mass ?? 1300;
        propList.push(mover);
      }
      return propList;
    },
    /**
     * A street prop hit this car: the visible crush and a little health damage, through the same crumple path as a crash, at the
     * reduced size the prop's weight gives. `point` and `normal` are world space, the normal pointing out of the car at the prop.
     */
    propImpact(id, { point, normal, deltaV = 0, damage = 0, kind = 'prop' }) {
      const car = lookup.get(id);
      if (!car?.state || car.state.destroyed) return false;
      const { state } = car;
      rotation.fromArray(state.quaternion).invert();
      const [width, height, length] = modelFor(id).definition.dimensionsM;
      const local = propLocal.set(point[0] - state.position[0], point[1] - state.position[1], point[2] - state.position[2]).applyQuaternion(rotation);
      // The prop is a point in the road ahead; the dent lands on the car's body where its centre line meets the bumper.
      const localPoint = [Math.max(-width / 2, Math.min(width / 2, local.x)), Math.max(0.35, Math.min(height * 0.65, local.y)),
        Math.max(-length / 2, Math.min(length / 2, local.z))];
      propLocal.set(normal[0], 0, normal[2]).applyQuaternion(rotation).normalize();
      vehicleEvent('vehicle:crumple', { id, crash: `prop-${++propSerial}`, deltaV, speed: deltaV * 2, point, localPoint,
        localNormal: [propLocal.x, 0, propLocal.z], other: null, surface: 'metal', prop: kind });
      if (damage > 0) dynamics.damageBody(id, { amount: Math.min(1, damage), point, localPoint, cause: 'prop' });
      return true;
    },
    // A shop dialog pauses the game, so one opened mid get-in would freeze the player at the door: seated first (B11).
    canService() {
      const car = lookup.get(interaction.id);
      return Boolean(car && !carEntry.transferring && interaction.seat === modelFor(car.id).driver.id &&
        !entryRefusal(car.state) && upY(car.state) >= 0.75 && stopped(car.state));
    },
    needsRepair() {
      const car = lookup.get(interaction.id);
      return Boolean(car && (car.impacts?.size || car.state.scratches?.length || hasChassisDamage(car.state) ||
        Object.values(car.state.tires).some(tire => tire.state !== 'intact')));
    },
    repair() {
      if (!this.canService()) return false;
      const car = lookup.get(interaction.id);
      dynamics.setBodyDamage(car.id, newDamage());
      dynamics.repairTires(car.id);
      car.impacts?.clear();
      car.visual?.resetDamage();
      refreshDamage(car);
      captureDamage(car);
      emit('vehicle:repaired', { id: car.id });
      invalidate();
      return true;
    },
    respray(paint) {
      const car = lookup.get(interaction.id);
      if (serviceForVehicle(car?.id)) return false;
      if (!this.canService()) return false;
      paint ??= car.paint === '#34776d' ? '#b49565' : '#34776d';
      if (paint === car.paint) return false;
      const previous = car.paint;
      car.paint = paint;
      // A fresh coat covers the scratches (the dents stay).
      if (dynamics.clearScratches(car.id)) {
        refreshDamage(car);
        captureDamage(car);
      }
      car.visual?.dispose();
      car.visual = null;
      car.dirty = true;
      emit('vehicle:resprayed', { id: car.id, from: previous, paint });
      invalidate();
      return true;
    },
    get currentPaint() { return lookup.get(interaction.id)?.paint; },
    get ownedId() { return ownedId; },
    claimCurrent() {
      const car = lookup.get(interaction.id);
      if (ownedId || !this.canService() || car.mission || car.ambient) return false;
      car.lane = car.slot = undefined;
      ownedId = car.id;
      return true;
    },
    buyCar(position, { modelId, paint }) {
      if (ownedId || cars.some(({ state }) => Math.hypot(state.position[0] - position[0], state.position[2] - position[2]) < 4)) return false;
      let id;
      do id = `aster-${++serial}`; while (lookup.has(id));
      const car = { id, position, yaw: Math.PI, modelId, paint };
      addCar(car);
      lookup.set(id, car);
      cars.push(car);
      ownedId = id;
      invalidate();
      return true;
    },
    sellOwned() {
      const car = lookup.get(ownedId);
      if (!car || !stopped(car.state) || Object.keys(car.state.occupants).length) return 'Park your car and get out first.';
      if (core.cargoState(car.id)?.items.length) return 'Empty the trunk before selling this car.';
      forget(car);
      invalidate();
      return '';
    },
    // B9 garages: the player owns several cars. `kept` cars are theirs (stored, displayed or out): ambient crime and the parked
    // refill leave them alone. `ownedId` stays C8's one registered car (the one the shops and the bay mean).
    keep(id, kept = true) {
      const car = lookup.get(id);
      if (!car) return false;
      car.kept = Boolean(kept);
      return true;
    },
    setOwned(id) {
      if (id != null && !lookup.has(id)) return false;
      ownedId = id ?? undefined;
      return true;
    },
    /** A kept car at a garage slot or a valet drop. Null when another car stands within 3 m. */
    spawnOwned(position, { modelId, paint, yaw = Math.PI }) {
      if (cars.some(({ state }) => Math.hypot(state.position[0] - position[0], state.position[2] - position[2]) < 3)) return null;
      let id;
      do id = `aster-${++serial}`; while (lookup.has(id));
      const car = { id, position, yaw, modelId: canonicalModelId(modelId), paint, kept: true };
      addCar(car, 'low');
      lookup.set(id, car);
      cars.push(car);
      invalidate();
      return id;
    },
    /** Can the player keep the car they drive (not a mission, traffic or service vehicle)? */
    storable() {
      const car = lookup.get(interaction.id);
      return Boolean(car && !car.mission && !car.ambient && !serviceForVehicle(car.id));
    },
    /**
     * B9: stands the seated player at `position` without the door (a car just stored in a full two-car bay, where
     * the walls and the neighbour block both doors). The car must be at rest.
     */
    exitTo(position, yaw) {
      const id = interaction.id, seat = interaction.seat, car = lookup.get(id);
      if (!car || carjack.state || carEntry.transferring || !stopped(car.state)) return false;
      carEntry.cancel();
      interaction.release();
      input.setDriving(false);
      standPlayer(position, yaw);
      emit('vehicle:exited', { vehicleId: id, occupantId: 'player', seat, position, placed: true });
      return true;
    },
    /** B9: a provider saved with the driving checkpoint (committed after the cars are back). */
    registerCheckpoint: (name, provider, empty) => checkpoint.register(name, provider, empty),
    /** Removes an empty, stopped kept car (a stored car leaving the display radius). */
    despawnKept(id) {
      const car = lookup.get(id);
      if (!car?.kept || interaction.id === id || !stopped(car.state) || Object.keys(car.state.occupants).length) return false;
      forget(car);
      invalidate();
      return true;
    },
    /**
     * Police extraction (B1): the arresting officer walks from `from` (a world point, or 4 m out from the door) to the
     * seated player's door and drags the player out. Returns the seconds the scene needs, or 0 when it cannot play
     * (moving or tipped car, no animated seat, the officer puppet not loaded yet).
     */
    extract(from = null) {
      const id = interaction.id, car = lookup.get(id);
      if (!car || !carEntry.seated || carEntry.action.id !== id || Math.abs(car.state.speed) > 1.5 || upY(car.state) < 0.75) return 0;
      const seatId = interaction.seat, anchor = dynamics.seatPose(id, seatId);
      const out = [anchor.exit[0] - anchor.entry[0], 0, anchor.exit[2] - anchor.entry[2]];
      const length = Math.hypot(out[0], out[2]) || 1;
      let start = from ? [from[0], anchor.exit[1], from[2]] : null;
      if (!start || Math.hypot(start[0] - anchor.exit[0], start[2] - anchor.exit[2]) > 14) {
        start = [anchor.exit[0] + out[0] / length * 4, anchor.exit[1], anchor.exit[2] + out[2] / length * 4];
      }
      const ok = carEntry.extracted({ id, modelId: car.modelId, pool: officers,
        from: { position: start, yaw: Math.atan2(anchor.exit[0] - start[0], anchor.exit[2] - start[2]) },
        onRelease() {
          if (interaction.id !== id) return;
          interaction.release();
          input.setDriving(false);
          syncMasks();
          emit('vehicle:exited', { vehicleId: id, occupantId: 'player', seat: seatId, extracted: true });
        },
        onDone(at, yaw) {
          if (interaction.id === id) interaction.release();
          standPlayer([at[0], anchor.exit[1], at[2]], yaw);
          emit('vehicle:transfer-done', { vehicleId: id, kind: 'extract' });
        } });
      if (!ok) return 0;
      input.setDriving(false);
      emit('vehicle:extraction', { vehicleId: id, seat: seatId });
      return 7;
    },
    respawn(spawn) {
      shaken.clear();
      for (const id of [...npcScenes.keys()]) endNpcScene(id);
      for (const id of [...occupantExits.keys()]) endOccupantExits(id);
      carjack.abort();
      carEntry.cancel();
      player.setRider?.(null);
      pendingLanding = null;
      hiddenSeats.clear();
      interaction.release();
      input.setDriving(false);
      player.setSeated(false);
      player.teleport(spawn);
      syncMasks();
    },
    hud() {
      // seated in a bus or a train (transit): the cars outside are not in reach, so they offer nothing
      if (riderElsewhere()) return { nearby: null, passenger: null, panel: null, cargo: null, riding: true };
      if (!interaction.id) {
        const from = player.getPose().position;
        const entry = nearby(from);
        const passenger = !carjack.state && nearby(from, true);
        const panel = !carjack.state && partTarget(from);
        const candidate = panel && partTarget(from, true);
        const cargo = candidate && core.cargoState(candidate.id);
        const part = panel && core.state(panel.id).parts[panel.part];
        // B11: a car rolling faster than a sprint can match is named, and refused, as too fast
        const rail = !entry && ambientEntry(from, 2.45);
        const fast = entry ? entry.tooFast : rail?.speed > ENTER_MAX;
        const verb = entry ? entry.refusal ? 'check vehicle' : entry.occupied ? 'carjack' : entry.locked ? 'break in' : 'enter' : rail ? 'carjack' : null;
        return { nearby: !carjack.state && !carEntry.transferring && verb ? fast ? `${verb} — too fast` : verb : null,
        passenger: passenger?.claimSeat !== entry?.claimSeat && !passenger?.refusal ? passenger?.claimSeat : null,
        panel: panel && `${part.target > 0.5 ? 'close' : 'open'} ${panel.kind.replace('_', ' ')}`,
        cargo: cargo?.accessible ? cargo : null };
      }
      const current = lookup.get(interaction.id).state, speed = Math.hypot(current.linear[0], current.linear[2]);
      const choice = animatedCar(interaction.id) && upY(current) >= 0.75 ? exitChoice(speed) : 'exit';
      // exit: what F does now ('exit', 'step out', 'jump out' - held), for the prompt. transferring: getting in or out is
      // still playing (the seat is claimed from the first step of an entry, B11 run-ups included), so the keys do nothing yet
      return { current, core: core.state(interaction.id), seat: interaction.seat,
        exit: choice === 'step' ? 'step out' : choice === 'dive' ? 'jump out' : 'exit', speedKmh: speed * 3.6,
        transferring: carEntry.holdsCar };
    },
    setInventory(source) { inventory = source; },
    setFireFuses(capture) { fireFuses = capture; },
    togglePart() {
      if (interaction.id || carjack.state || riderElsewhere()) return false;
      const target = partTarget(player.getPose().position);
      if (!target) return false;
      const { id, part } = target;
      const state = core.state(id).parts[part];
      const changed = setPanel(id, part, state.target > 0.5 ? 0 : 1);
      if (!changed) message(state.locked ? 'That panel is locked.' : 'Stop the vehicle to open it.');
      return changed;
    },
    transferCargo(take) {
      if (interaction.id || carjack.state || riderElsewhere()) return;
      return cargoAction(take, partTarget(player.getPose().position, true));
    },
    step() {
      const protectedId = interaction.protectedId;
      interaction.step(FIXED_STEP);
      const action = carjack.state;
      if (action) {
        const car = lookup.get(action.id);
        const state = car && dynamics.state(car.id);
        const entry = state && dynamics.seatPose(car.id, selectedEntry.seat).entry;
        // a moving carjack (B11) measures from the runner (the capsule waits where the run began); the run-up gives up
        // on its own when the car gets away
        const from = (carEntry.action?.id === action.id && carEntry.position()) || doorPose().position;
        carjack.tick(FIXED_STEP, { speed: state ? Math.hypot(state.linear[0], state.linear[2]) : Infinity,
          valid: Boolean(state && !state.destroyed && !state.engineFire &&
            Math.hypot(...entry.map((value, i) => value - from[i])) <= (action.moving ? 12 : 3.1)) });
      }
      if (interaction.protectedId !== protectedId) syncMasks();
      carEntry.tick();
      for (const [id, { scene }] of npcScenes) if (!scene.update(FIXED_STEP)) endNpcScene(id);
      for (const [id, scenes] of occupantExits) {
        const running = scenes.filter(scene => scene.update(FIXED_STEP));
        if (running.length) occupantExits.set(id, running);
        else occupantExits.delete(id);
      }
      if (bailHeld) {
        if (!interaction.id || !input.held('KeyF')) bailHeld = null;
        else if ((bailHeld.held += FIXED_STEP) >= BAIL_HOLD) {
          bailHeld = null;
          bail();
        }
      }
      for (const [id, hold] of shaken) {
        const state = lookup.get(id)?.state;
        const before = hold.t;
        hold.t += FIXED_STEP;
        if (!state || interaction.id === id || carjack.state?.id === id || hold.t > SHAKE_LIMIT ||
            hold.t > SHAKE_KEEP && (hold.steered || Math.hypot(state.linear[0], state.linear[2]) <= STOPPED_SPEED)) shaken.delete(id);
        else if (before <= SHAKE_KEEP && hold.t > SHAKE_KEEP) core.setControls(id, PULL_UP);
      }
      // a moving entry rolls on (coasting) until the player is in the seat
      interaction.controls(input.drivingControls(), activityBrake || carEntry.holdsCar, carEntry.movingTransfer);
      for (const [id, mps] of cruise) {
        // a removed car (a test reset) drops out before its body is asked for
        const state = lookup.get(id)?.state, body = state && dynamics.body(id);
        // held through a running entry; the player's own driving (or a step-out from it) ends it
        if (!body || !state || (interaction.id === id && !(carEntry.movingTransfer && carEntry.action?.id === id))) {
          cruise.delete(id);
          continue;
        }
        const yaw = heading(state.quaternion);
        physics.setVelocity(body, [Math.sin(yaw) * mps, state.linear[1], Math.cos(yaw) * mps], [0, 0, 0]);
      }
      dynamics.setSurfaceGrip(timeWeather?.grip?.() ?? 1);
      dynamics.step(FIXED_STEP);
      models.stepDebris(FIXED_STEP);
      for (const id of movingPanels) {
        const { parts } = core.state(id);
        if (!Object.values(parts).some(part => !part.locked && part.fraction !== part.target)) movingPanels.delete(id);
      }
    },
    refresh,
    updateLOD(observer, quality, now) {
      carEntry.setTier(quality);
      carMaterials?.setQuality(quality);
      sceneQuality = quality;
      if (now !== undefined) parkClock = now;
      lodClock = performance.now() / 1000;
      impostors?.setTier(quality);
      impostorsDue.clear();
      parking.update(observer, quality, parkClock);
      liveSlotKeys.clear();
      for (const car of cars) if (car.parkedSlot && !car.ambient) liveSlotKeys.add(impostorKey(car));
      for (const car of cars) {
        if (car.ambient) {
          car.visual?.dispose();
          car.visual = null;
          continue;
        }
        const [x, , z] = car.state.position;
        const occupied = interaction.id === car.id;
        const distance = Math.hypot(x - observer.x, z - observer.z);
        // Past the physics tiles a car keeps no body work, but it is still drawn (as its impostor) to the draw distance.
        const loaded = occupied || city.isLoaded?.({ x, z }) !== false;
        const next = vehicleLOD({ distance, quality, occupied, parked: Boolean(car.parkedSlot),
          moving: isMoving(car.state) || upY(car.state) < 0.75, currentTier: car.state.tier, currentLOD: car.lodLevel,
          marked: marked(car.state) });
        if (!loaded) next.tier = 'minimal';
        if (next.tier !== car.state.tier) {
          if (next.tier === 'minimal') {
            physics.setVelocity(dynamics.body(car.id), [0, 0, 0], [0, 0, 0]);
          }
          dynamics.setTier(car.id, next.tier);
          car.state = stateOf(car);
          car.dirty = true;
          syncMasks();
        }
        const key = impostorKey(car);
        // A damaged or moving car has no faithful impostor: it stays on its far mesh to the draw distance.
        const mesh = next.mesh === 'impostor' && !impostorFits(car) ? 2 : next.mesh;
        car.lodLevel = mesh;
        if (mesh === 'impostor' && impostors.show(key, car.modelId, car.paint, car.state.position, heading(car.state.quaternion),
          { now: lodClock })) {
          // Cross-fade: the model stays until the impostor has dithered in over it.
          if (car.visual && impostors.opaque(key)) { car.visual.dispose(); car.visual = null; }
          continue;
        }
        if (mesh === 'impostor' && impostors && !impostors.ready(car.modelId)) impostorsDue.add(car.modelId);
        // Start-up (impostor bakes held until the first frames are drawn): a car past the LOD0 range waits, drawn by neither
        // mesh nor impostor. Its LOD1/LOD2 model would load and link every model's programs (the start-up prewarm compiles the
        // whole scene) while the first frame waits on them; the cars come in a moment after it.
        const waits = impostors?.held && !occupied && (mesh === 'impostor' || mesh >= 1);
        const level = waits ? null : mesh === 'impostor' ? 2 : mesh;
        if (level === null) {
          car.visual?.dispose();
          car.visual = null;
        } else {
          if (!car.visual) {
            car.visual = models.create(car.modelId, car.paint, scene, invalidate, quality, () => car.impacts, false, car.id);
            car.dirty = true;
          }
          car.visual.setQuality(quality);
          car.visual.setLOD(level);
        }
        // Coming back in: the impostor stays until the mesh has loaded (if it still shows the car as it is), then dithers out.
        if (impostors?.has(key)) {
          if (level === null || car.visual?.root || !impostorFits(car)) impostors.hide(key, { now: lodClock });
          else impostors.show(key, car.modelId, car.paint, car.state.position, heading(car.state.quaternion), { now: lodClock });
        }
      }
      updateSlotGhosts(observer, quality);
      awaitImpostors();
    },
    setWeatherLighting(enabled) {
      if (enabled === weatherLights) return;
      weatherLights = enabled;
      for (const car of cars) {
        core.setLights(car.id, enabled);
        car.dirty = true;
      }
    },
    render(collectBeam) {
      const observer = collectBeam ? this.target : null;
      // Crash dents run a few milliseconds per frame; keep drawing until the backlog is clear.
      models.pumpDamage();
      if (models.dentsPending) invalidate();
      carMaterials?.frame();
      // Impostor cross-fades run on the frame clock.
      if (impostors?.update(performance.now() / 1000)) invalidate();
      for (const car of cars) {
        if (!car.visual) continue;
        const swing = carEntry.swingDoor(car.id);
        if (car.dirty || swing) {
          const coreState = core.state(car.id);
          if (swing && coreState.parts[swing.door]) coreState.parts[swing.door].fraction = Math.max(coreState.parts[swing.door].fraction, swing.fraction);
          car.visual.update(car.state, coreState);
          car.dirty = Boolean(swing);
        }
        collectBeam?.(car.visual.root, observer);
      }
    },
    captureCheckpoint: checkpoint.capture,
    restoreCheckpoint(snapshot, missionVehicle) {
      checkpoint.restore(snapshot);
      const car = lookup.get(missionVehicle);
      if (car) car.mission = true;
    },
    coolEngine(id) {
      const car = lookup.get(id);
      if (!car || car.state.destroyed || !car.state.engineFire) return false;
      const { health, zones } = car.state;
      dynamics.setBodyDamage(id, { health, zones, engine: DAMAGE_STAGES.dark });
      refreshDamage(car);
      invalidate();
      return true;
    },
    igniteJobCar(id) {
      const car = lookup.get(id);
      if (!car || car.state.destroyed || car.state.engineFire) return false;
      const { health, zones } = car.state;
      dynamics.setBodyDamage(id, { health, zones, engine: DAMAGE_STAGES.fire });
      refreshDamage(car);
      vehicleEvent('vehicle:engine-fire', { id, point: car.state.position, cause: 'fire-job', fuse: 22 });
      return true;
    },
    issueServiceVehicle(role, bay, yaw) {
      const { id, modelId, paint } = SERVICES[role];
      const previous = lookup.get(id);
      if (previous && interaction.id === id) return null;
      if (cars.some(car => car !== previous && car.state &&
          Math.hypot(car.state.position[0] - bay[0], car.state.position[2] - bay[2]) < SITE_CLEARANCE)) return null;
      if (previous) forget(previous);
      const car = { id, modelId, paint, position: bay, yaw, mission: true };
      lookup.set(id, car);
      cars.push(car);
      addCar(car, 'low');
      return id;
    },
    serviceLights(id, active, now) {
      lookup.get(id)?.visual?.emergencyLights(active, now);
    },
    spawnMissionVehicle(position, { modelId, locked, yaw = Math.PI, ephemeral = false }) {
      let id;
      do id = `aster-${++serial}`; while (lookup.has(id));
      const car = { id, position, yaw, modelId, paint: '#326f91', mission: true, ephemeral };
      lookup.set(id, car);
      cars.push(car);
      addCar(car, 'low');
      if (locked) lockDoors(id, true);
      return id;
    },
    releaseMissionVehicle(id) {
      const car = lookup.get(id);
      if (!car) return;
      if (interaction.id === id) car.mission = false;
      else forget(car);
    },
    quickSave() {
      if (carEntry.transferring || carjack.state) {
        message('Finish getting in or out first.');
        return;
      }
      checkpoint.save();
      message('Checkpoint saved.');
    },
    quickLoad() {
      const loaded = checkpoint.load();
      message(loaded ? 'Checkpoint loaded.' : 'No checkpoint saved for this city.');
    },
    debug() {
      return {
        currentId: interaction.id, protectedId: interaction.protectedId, rays, activeImpacts, impostorsBaking: Boolean(impostorWait),
        transfer: carEntry.debug(), npcScenes: [...npcScenes].map(([id, { scene, seat }]) => ({ id, seat, phase: scene.phase, landed: scene.landed, position: scene.position })), puppets: puppets ? { ready: puppets.ready, busy: puppets.busy } : null, npcRefusal,
        events: [...events], debris: models.debrisCount,
        // parkedSlot: the street-parking slot a car stands in (game/parking), null for every other car.
        cars: cars.map(car => ({ ...car.state, mesh: car.visual?.lod ?? null, paint: car.paint, parkedSlot: car.parkedSlot ?? null,
          core: core.state(car.id) })),
      };
    },
    dispose() {
      carEntry.dispose();
      puppets?.dispose();
      officers?.dispose();
      checkpoint.dispose();
      dynamics.dispose();
      core.dispose();
      for (const car of cars) car.visual?.dispose();
      models.dispose();
    },
  };
}
