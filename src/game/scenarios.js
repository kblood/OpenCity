import { Quaternion, Vector3 } from 'three';
import { WHEEL_NAMES } from '../vendor/extensions/vehicle-dynamics/index.js';
import { blocked as kerbBlocked } from '../vendor/extensions/parking/curb.js';
import { COLLISION } from './physics.js';
import { wheelHub } from './vehicles/trace.js';
import { DEFAULT_MODEL, PARKING_WEIGHTS, vehicleModel } from './vehicles/catalog.js';
import { insideAny, surfaceAt } from './city/anchors.js';
import { buildingBoxAt, buildingBoxes, colliderBoxes, openRun, segmentHitsBox, wallFacingEast } from './city/spots.js';
import { shopCollisionLayout } from './economy/locations.js';
import { findRunway } from './runway.js';

const length = (value, min, max) => {
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`Expected an integer from ${min} to ${max}`);
  return value;
};

/** A lane spawn heading +z (yaw 0, the 'vehicle' scenario's heading) with road under every point of the 260 m ahead, nearest the player's start. */
export function realDrivingStart(city) {
  const [sx, , sz] = city.spawns.player.position;
  let best = null, bestDistance = Infinity;
  for (const { position: [px, , pz], yaw } of city.spawns.vehicles) {
    if (Math.abs(Math.atan2(Math.sin(yaw), Math.cos(yaw))) > 0.01) continue;
    const distance = Math.hypot(px - sx, pz - sz);
    if (distance >= bestDistance) continue;
    let clear = true;
    for (let d = -10; d <= 260 && clear; d += 4) clear = surfaceAt(city, px, pz + d) === 'road';
    if (clear) { best = [px, 0.02, pz]; bestDistance = distance; }
  }
  if (!best) throw new Error('This city has no straight +z street for the drive start');
  return best;
}

// Where the traffic-car fixture tries to start its car on the lane by the yard (fractions of the lane), first to last.
const LINE_OF_FIRE_STARTS = [0.53, 0.42, 0.64, 0.31, 0.2, 0.75, 0.1];
// The parking exclusion owner the traffic-car fixture keeps its kerb clear with (a loading zone, as the economy's home bay is).
const LINE_OF_FIRE_KERB = 'scenario-line-of-fire';

const LEGACY_YARD = [24, 24];   // the legacy plaza block centre, the origin the old smoke literals were written from

export function createTestScenarios({ hooks, city, physics, collision, player, vehicles, combat, life, props, wake, vehicleMessage, message }) {
  // R7-5: the real city has no plaza; fixtures are placed round the player's start.
  const { x, z } = city.blocks.find(block => block.plaza) ?? { x: city.spawns.player.position[0], z: city.spawns.player.position[2] };
  const ground = city.grid.curb;
  const at = (dx = 0, dz = 0) => [x + dx, ground, z + dz];
  const fixtureIds = new Set();
  const trafficIds = new Set();
  const closedLanes = [];
  const yardKerbs = [];
  const intervals = [];
  // The buildings as the game collides with them (B9 sites and B10 lots replace block.buildings; the real world's are tile
  // structures), worked out on first use.
  let buildingCache;
  const buildings = () => buildingCache ??= buildingBoxes(city);
  // Every solid the cars collide with that a fixture could be parked into (the tiles' boxes and, as physics.js adds them, the shops).
  let solidCache;
  const solids = () => solidCache ??= [...colliderBoxes(city), ...(city.real && !city.economy ? [] : shopCollisionLayout(city).flatMap(shop => shop.boxes))];
  let lastFrame, tracking, crossingStart;
  let benchmark, view;
  // Short straight legs between junctions keep normal traffic in view without crossing its path. The real world has no 48 m grid
  // (pitch 0 put this on the pavement in front of the spawn): there it is the +z lane spawn nearest the spawn with 260 m of street ahead.
  const drivingStart = city.real ? realDrivingStart(city) : [x - city.grid.pitch / 2 - 0.4, 0.02, z - city.grid.pitch * 2.5 + 8];

  // R7-8b: the real city has no Outer Reach. Its long straight is the north-south arterial (1.2 km of road with no building on
  // it), and its northbound lanes head +z like the legacy legs: [inner lane x, outer lane x]. (A merge had dropped this
  // declaration, so every highwayStart() threw "arterial is not defined".)
  const arterial = city.real ? city.laneGraph.edges
    .filter(edge => edge.kind === 'lane' && edge.street === 'arterial.ns' && edge.direction[0] === 0 && edge.direction[1] === 1)
    .map(edge => edge.path[0].x).filter((value, i, all) => all.indexOf(value) === i).sort((a, b) => Math.abs(a) - Math.abs(b)) : null;

  // The inner lane of the Outer Reach's east straight, heading +z (as 'traffic-crash' at: 'highway'). Real: the arterial's inner
  // northbound lane from its south end, 1.1 km of straight road for a 60+ km/h run.
  const highwayStart = () => arterial ? [arterial[0], 0.05, -540] : [city.highway.edge - 2.15, ground + 0.05, -(city.highway.edge - 48) + 40];

  // A test car set rolling on the driving leg meets only what the test puts there: the leg's lanes close to traffic for `ahead` metres
  // (+z) until the next scenario. R7-8b: on the real arterial's kerb lane a bus dwelling at its stop 20 m ahead stopped b11's rolling
  // car before the player reached its door (HIGH).
  function clearLeg(start, ahead = 45) {
    return clearYard([start, [start[0], start[1], start[2] + ahead]], 4, { closeRoads: true });
  }

  // The 'vehicle' fixture's spot: the yard when the car has 20 m of open ground ahead there, else the nearest yard spot that has
  // (the legacy plaza's R7-6 shop row stands 1.6 m in front of the yard centre, so a car parked there could not drive off).
  function parkedSpot(yaw) {
    const [px, pz] = openRun(city, at(), yaw, { boxes: solids() });
    return [px, ground, pz];
  }

  function drivingLeg(car) {
    hooks.vehicles.pose(car, { position: drivingStart, quaternion: [0, 0, 0, 1], linear: [0, 0, 8], angular: [0, 0, 0] });
  }

  function spawn(position = at(), options) {
    const id = hooks.vehicles.spawn(position, options);
    fixtureIds.add(id);
    return id;
  }

  // The yard is shared with the city: the first kerb car parks by the spawn (legacy: on the plaza's own street, in the crash
  // smokes' run-up), refills and district cars park near it, and traffic passes. A fixture clears the box round the points it uses
  // (plus `margin` metres) before it places anything, so its cars meet only what it placed.
  // With `closeRoads` the lanes through that box are closed to traffic as well, until the next scenario: a fixture whose drive crosses
  // a street (the legacy plaza is 36 m across, so a 56 m run-up to a wall leaves it) would otherwise meet whatever traffic is passing.
  function clearYard(points, margin = 4, { closeRoads = false } = {}) {
    const xs = points.map(point => point[0]), zs = points.map(point => point.at(-1));
    const box = [Math.min(...xs) - margin, Math.min(...zs) - margin, Math.max(...xs) + margin, Math.max(...zs) + margin];
    const keep = [...fixtureIds, ...trafficIds];
    if (closeRoads) closedLanes.push(...lifeTest.closeArea(box, keep).closed);
    // The kerb in the box stays clear until the next scenario (a parking exclusion, as a bus stop's): clearArea removes only the cars
    // standing there now, and the parking manager builds a slot's car whenever the viewer comes near it, so a slot it had not yet
    // built when the yard was cleared filled in later, in the run-up. Only while kerb parking is on (registering rebakes the kerb).
    const parking = vehicles.parking;
    if (parking?.registry?.ownedBy?.('kerb')?.length > 0) {
      yardKerbs.push({ min: [box[0], box[1]], max: [box[2], box[3]], source: 'fixture-yard' });
      parking.registerExclusions('fixture-yard', [...yardKerbs]);
    }
    const cars = hooks.vehicles.clearArea(box, keep);
    const traffic = lifeTest.removeNear((box[0] + box[2]) / 2, (box[1] + box[3]) / 2, Math.hypot(box[2] - box[0], box[3] - box[1]) / 2, keep);
    return [...cars, ...traffic];
  }

  function approach(id, seat = 'driver', extra = 0.27) {
    const { entry, exit } = hooks.vehicles.entry(id, seat);
    const out = new Vector3().fromArray(exit).sub(new Vector3().fromArray(entry)).normalize();
    player.teleport({ position: new Vector3().fromArray(entry).addScaledVector(out, extra).toArray(),
      yaw: Math.atan2(-out.x, -out.z) });
  }

  function enter(id, side) {
    approach(id, side);
    if (!vehicles.toggle() || vehicles.current?.id !== id) throw new Error(`Could not seat the player in ${id}`);
  }

  function damage(id, amount) {
    const hit = { point: hooks.vehicles.read(id).position, localPoint: [0, 0.85, 2.2], normal: [0, 0, 1] };
    vehicles.damageBodies([{ id, hit, amount, cause: 'fixture' }]);
  }

  function tip(id, orientation) {
    if (!['roof', 'side'].includes(orientation)) throw new RangeError('Expected roof or side');
    const angle = orientation === 'roof' ? Math.PI : Math.PI / 2;
    const { position: [x, y, z], quaternion } = hooks.vehicles.read(id);
    // Roll the car about its own length, keeping its heading: a car tipped on a lane still lies along that lane. (A bare world-Z roll
    // turned a lane car crosswise, onto the legacy kerb lamp beside it, where recovery rightly found no clear spot.)
    const roll = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), angle);
    hooks.vehicles.pose(id, { position: [x, y + (orientation === 'roof' ? 1.39 : 1.02), z],
      quaternion: new Quaternion().fromArray(quaternion).multiply(roll).toArray(), linear: [0, 0, 0], angular: [0, 0, 0] });
  }

  function reset() {
    if (combat.dead) throw new Error('Wait for the hospital respawn before setting up another scenario');
    vehicles.respawn(city.spawns.player);
    for (const id of trafficIds) lifeTest.remove(id);
    lifeTest.reopen(closedLanes.splice(0));
    if (yardKerbs.splice(0).length) vehicles.parking.unregisterExclusions('fixture-yard');
    for (const id of [...fixtureIds, ...trafficIds]) hooks.vehicles.remove(id);
    fixtureIds.clear();
    trafficIds.clear();
    lifeTest.wanted(0);
    vehicles.parking.unregisterExclusions(LINE_OF_FIRE_KERB);
    hooks.clearEmergency();
    hooks.resetPeople();
    hooks.combat.reset();
    vehicleMessage('');
    intervals.length = 0;
    lastFrame = undefined;
    tracking = undefined;
    crossingStart = undefined;
    benchmark = view = undefined;
    wake();
  }

  const lifeTest = hooks.life;
  hooks.crossingStarted = (id, intersection) => {
    crossingStart ??= { id, intersection, phase: life.phase(intersection), traffic: lifeTest.crossingTraffic(intersection) };
  };
  const setups = {
    'emergency-patient'() {
      const position = [7.2, ground, -24];
      const [person] = hooks.placePeople([position]);
      player.teleport({ position: [7.5, ground, -31], yaw: 0 });
      return { person, aim: [position[0], position[1] + 1.24, position[2]] };
    },
    'emergency-fire'() {
      const car = spawn([4.3, 0, -25], { modelId: 'vireo_coupe', yaw: Math.PI });
      hooks.vehicles.setDamageStage(car, 'dark');
      player.teleport({ position: [6.9, ground, -34], yaw: 0 });
      return { car, aim: [4.3, .81, -26.96] };
    },
    'perf-idle'() { return { position: city.spawns.player.position }; },
    'perf-walk'() {
      const start = at(-4, -11);
      player.teleport({ position: start, yaw: 0 });
      benchmark = { walk: start };
      return { position: start };
    },
    'perf-drive'() {
      const car = spawn(drivingStart);
      enter(car);
      drivingLeg(car);
      benchmark = { drive: car };
      return { car, position: drivingStart };
    },
    'perf-firefight'() {
      player.teleport({ position: at(0, -8), yaw: 0 });
      const cars = [spawn(at(-2.8, 6)), spawn(at(3.2, 8), { modelId: 'vireo_coupe' })];
      const wanted = lifeTest.wanted(3);
      benchmark = { burn: [...cars] };
      return { cars, wanted };
    },
    'perf-lineup'() {
      const models = PARKING_WEIGHTS.map(([id]) => id);
      const cars = models.map((modelId, i) => spawn(at((i - 1.5) * 2.65, 1.9), { modelId, yaw: Math.PI - 0.25 }));
      player.teleport({ position: at(0, -1), yaw: 0 });
      benchmark = { lineup: true };
      return { cars, models };
    },
    // `road: true` parks it on the straight lane used by perf-drive, facing down the street (room to reach speed, e.g. to bail);
    // `road: 'highway'` on the Outer Reach's long east straight (room for 60+ km/h, B11).
    'vehicle'({ modelId = DEFAULT_MODEL, yaw = 0, road = false }) {
      const { definition, driver, seats } = vehicleModel(modelId);
      if (!Number.isFinite(yaw)) throw new TypeError('Expected a finite vehicle heading');
      if (road === 'highway' && !city.highway && !arterial) throw new Error('This city has no highway');
      if (road && road !== 'highway') clearLeg(drivingStart);
      const car = road === 'highway' ? spawn(highwayStart(), { modelId, yaw: 0 }) :
        road ? spawn(drivingStart, { modelId, yaw: 0 }) : spawn(parkedSpot(yaw), { modelId, yaw });
      approach(car, driver.id);
      return { car, modelId, driver: driver.id, seats: seats.map(seat => seat.id), cargoPart: definition.cargo.part };
    },
    // L1 distance sweep: a parked car with a person beside it on the Outer Reach's long east straight (500 m of clear road
    // heading +z), for photographs from 25 to 400 m. The caller moves the player (the LOD observer) and the test camera.
    'lod-sweep'({ modelId = DEFAULT_MODEL, paint = '#8a2f2a', yaw = 0.6 }) {
      if (!city.highway) throw new Error('This city has no highway');
      vehicleModel(modelId);
      // On the deck (the straight is a viaduct over the shore), clear of the corner at z = -248.
      const [cx, , cz] = highwayStart();
      const deck = city.highway.height;
      const car = spawn([cx, deck + 0.05, cz - 30], { modelId, paint, yaw });
      // Clear of the car's doors (a person against a door opens it, which would change the car between two photographs).
      const [person] = hooks.placePeople([[cx - 4.4, deck, cz - 29]]);
      player.teleport({ position: [cx - 4, deck + 0.05, cz - 22], yaw: Math.PI });
      return { car, person, target: [cx - 1, deck, cz - 30], toward: [0, 0, 1] };
    },
    // B11: an empty car rolling down the perf-drive street at a steady `speed` m/s, the player `behind` metres behind its
    // `seat` door, facing down the street (sprint after it and get in on the run).
    'rolling-car'({ modelId = DEFAULT_MODEL, speed = 10 / 3.6, behind = 6, seat = 'driver' }) {
      vehicleModel(modelId);
      if (!Number.isFinite(speed) || speed < 0 || speed > 12) throw new RangeError('Expected a speed from 0 to 12 m/s');
      if (!Number.isFinite(behind) || behind < 0 || behind > 30) throw new RangeError('Expected 0 to 30 metres behind');
      clearLeg(drivingStart);
      const car = spawn(drivingStart, { modelId, yaw: 0 });
      const { entry, exit } = hooks.vehicles.entry(car, seat);
      const out = Math.sign(exit[0] - entry[0]) || -1;
      player.teleport({ position: [exit[0] + out * 0.4, exit[1], exit[2] - behind], yaw: 0 });
      hooks.vehicles.cruise(car, speed);
      return { car, speed, seat };
    },
    // The player watches from `distance` metres south, facing north: C16 put the plaza market's shell on the north side
    // (z + 2 to z + 11), where the old spot (z + 9.5, facing south) stood the player inside it with the camera in its walls.
    'vehicle-damage'({ stage = 'clean', distance = 9.5 }) {
      const models = [DEFAULT_MODEL, 'vireo_coupe', 'mote_hatch', 'halden_suv'];
      clearYard([at(-4.65), at(4.65), at(0, -distance - 5)]);
      const cars = models.map((modelId, i) => spawn(at((i - 1.5) * 3.1), { modelId }));
      player.teleport({ position: at(0, -distance), yaw: 0 });
      for (const id of cars) hooks.vehicles.setDamageStage(id, stage);
      return { cars };
    },
    // Cars parked on the plaza for a crash, e.g. { modelId, at: [dx, dz], yaw }; the player waits a few metres off.
    // A straight static concrete wall (no mesh: the caller draws one) for scrape tests: `dx`,`dz` from the plaza centre, `lengthM` long.
    'scratch-wall'({ dx = 0, dz = 0, lengthM = 40, alongX = false, height = 3, thickness = 0.6 }) {
      const size = alongX ? [lengthM, height, thickness] : [thickness, height, lengthM];
      const center = at(dx, dz);
      center[1] = ground + height / 2;
      physics.addBody([{ type: 'box', size, offset: [0, 0, 0] }], 0, { position: center }, { userData: { surface: 'concrete' }, contacts: false, group: COLLISION.city });
      return { center, size };
    },
    // A car launched along a static concrete wall, touching it (`gap` metres of clearance, negative = overlap), drifting in slightly so it keeps
    // rubbing: a physics-driven scrape for the scratch smoke. The player waits `watch` metres from the plaza centre.
    'scratch-scrape'({ modelId = DEFAULT_MODEL, speedKmh = 40, gap = 0.2, drift = 0.35, lengthM = 40, dx = 3.2, dz = 15, watch = [-6, -20], at: where }) {
      const size = [0.6, 3, lengthM];
      // `at: 'highway'` puts the wall on the inner lane's right edge on the Outer Reach's long east straight (clear of plaza furniture).
      const highway = where === 'highway' && city.highway ? { x: city.highway.edge - 2.15 + (vehicleModel(modelId).definition.dimensionsM?.[0] / 2 || 0.9) + gap + size[0] / 2, z: -(city.highway.edge - 48) + 40 + lengthM / 2 - 3 } : null;
      const center = highway ? [highway.x, ground + size[1] / 2, highway.z] : at(dx, dz);
      if (!highway) center[1] = ground + size[1] / 2;
      physics.addBody([{ type: 'box', size, offset: [0, 0, 0] }], 0, { position: center }, { userData: { surface: 'concrete' }, contacts: false, group: COLLISION.city });
      const face = center[0] - size[0] / 2;
      const half = vehicleModel(modelId).definition.dimensionsM?.[0] / 2 || 0.9;
      const start = [face - half - gap, ground + 0.05, center[2] - lengthM / 2 + 3];
      const car = spawn(start, { modelId, yaw: 0 });
      if (highway) player.teleport({ position: [start[0] - 8, ground, start[2] - 10], yaw: Math.atan2(8, 10) });
      else player.teleport({ position: at(...watch), yaw: Math.atan2(-watch[0], -watch[1]) });
      return { car, wall: { center, size }, face, start, speedKmh, drift };
    },
    // `clear`: more [dx, dz] points the yard must be clear to (where a car will be driven), beside the cars and the player's spot.
    // `closeRoads`: close the lanes through that box to traffic until the next scenario (a drive that crosses a street).
    'vehicle-crash'({ cars, watch = [-9, -9], tuning, clear = [], closeRoads = false }) {
      if (!Array.isArray(cars) || cars.length < 1 || cars.length > 4) throw new RangeError('Expected one to four cars');
      const cleared = clearYard([...cars.map(({ at: [dx, dz] }) => at(dx, dz)), at(...watch), ...clear.map(([dx, dz]) => at(dx, dz))], 4, { closeRoads });
      const ids = cars.map(({ modelId = DEFAULT_MODEL, at: [dx, dz], yaw = 0 }) => spawn(at(dx, dz), { modelId, yaw, tuning }));
      player.teleport({ position: at(...watch), yaw: Math.atan2(-watch[0], -watch[1]) });
      return { cars: ids, origin: at(), cleared };
    },
    // A civilian traffic car on its lane and a plain test car on the same lane, `gap` metres ahead of it (role 'rammer': the traffic
    // car drives into the parked car's tail) or behind it (role 'victim': the test car is launched into the traffic car's tail).
    // `at: 'highway'` starts on the inner lane of the Outer Reach's east straight, a long run with no junction for the traffic car to
    // brake for (a rear hit on a car still at speed); `at: [x, z]` on the lane nearest to that point. The default is the plaza street.
    'traffic-crash'({ role = 'rammer', trafficModel = DEFAULT_MODEL, testModel = 'vireo_coupe', gap = 10, speed = 12, at: where }) {
      if (!['rammer', 'victim'].includes(role)) throw new RangeError('Expected rammer or victim');
      vehicleModel(trafficModel);
      vehicleModel(testModel);
      let point = { x, z: z - city.grid.pitch / 2 + 3.5 };
      if (where === 'highway') {
        if (!city.highway) throw new Error('This city has no highway');
        // The east straight runs from z = -(edge - 48) to +(edge - 48); its inner lanes (x < edge) travel towards +z.
        point = { x: city.highway.edge - 2.15, z: -(city.highway.edge - 48) + 40 };
      } else if (Array.isArray(where)) point = { x: where[0], z: where.at(-1) };
      else if (where !== undefined) throw new RangeError('Expected at: "highway" or [x, z]');
      const car = lifeTest.traffic(point, 'civilian', { modelId: trafficModel, speed });
      trafficIds.add(car);
      const pose = hooks.vehicles.read(car);
      const heading = new Vector3(0, 0, 1).applyQuaternion(new Quaternion().fromArray(pose.quaternion));
      const yaw = Math.atan2(heading.x, heading.z);
      const place = new Vector3().fromArray(pose.position).addScaledVector(heading, role === 'rammer' ? gap : -gap);
      const cleared = clearYard([pose.position, place.toArray()]);
      const other = spawn([place.x, pose.position[1] + 0.05, place.z], { modelId: testModel, yaw });
      return { traffic: car, other, heading: heading.toArray(), yaw, start: pose.position, cleared };
    },
    'wall-exit'() {
      // The building nearest the fixture yard with open ground east of its wall; the car parks against that wall, passenger side.
      const { wall, z: wallZ } = wallFacingEast(city, { from: at(), boxes: buildings() });
      const car = spawn([wall + 1.13, ground, wallZ]);
      enter(car, 'front-passenger');
      return { car, wallX: wall };
    },
    'boxed-exit'({ both = false }) {
      const car = spawn();
      enter(car, 'front-passenger');
      const blockers = [spawn(at(-2.27))];
      if (both) blockers.push(spawn(at(2.27)));
      return { car, blockers };
    },
    'burning-car'() {
      const car = spawn();
      approach(car);
      damage(car, 0.61);
      return { car };
    },
    'destroyed-car'() {
      const car = spawn();
      approach(car);
      vehicles.wreck(car, at());
      return { car };
    },
    'entry-under-fire'({ damage = 35 } = {}) {
      if (!Number.isFinite(damage) || damage <= 0) throw new RangeError('Damage must be positive');
      const car = spawn(at(), { locked: true });
      approach(car);
      if (!vehicles.toggle() || !vehicles.carjack) throw new Error('Could not start the break-in');
      hooks.combat.hitPlayer(damage, 'shot');
      return { car };
    },
    // speed: the 'moving' car's speed (m/s; B11 pulls a lone driver out on the run)
    carjack({ variant = 'moving', modelId = variant === 'police' ? undefined : DEFAULT_MODEL, speed: rolling = 1.65 }) {
      if (!['moving', 'fighting', 'passenger', 'full', 'locked', 'police'].includes(variant)) throw new RangeError('Unknown carjack variant');
      vehicleModel(modelId);
      let car;
      if (variant === 'locked') car = spawn(at(), { locked: true, modelId });
      else {
        const role = variant === 'police' ? 'police' : 'civilian';
        if (!Number.isFinite(rolling) || rolling < 0 || rolling > 12) throw new RangeError('Expected a speed from 0 to 12 m/s');
        const speed = variant === 'moving' ? rolling : 0;
        if (role === 'police') lifeTest.wanted(1);
        car = lifeTest.traffic({ x, z: z - city.grid.pitch / 2 + 3.5 }, role,
          { speed, paint: variant === 'fighting' ? 0.1 : 0.5, passenger: variant === 'passenger' || variant === 'full',
            // 'full': a third occupant behind the driver (models with their own rear doors)
            rear: variant === 'full' ? vehicleModel(modelId).seats.find(seat => seat.id === 'rear-left' && !seat.requiresFrontSeatFolded)?.id ?? null : null,
            patrol: role === 'police', modelId });
        trafficIds.add(car);
      }
      approach(car);
      return { car, variant, initialSpeed: hooks.vehicles.read(car).speed };
    },
    'tipped-car'({ orientation = 'roof', driver = 'player', modelId = DEFAULT_MODEL }) {
      if (!['player', 'civilian'].includes(driver)) throw new RangeError('Expected player or civilian');
      if (driver === 'civilian') {
        const car = setups['traffic-car']({ modelId }).car;
        tip(car, orientation);
        return { car };
      }
      const car = spawn(at(), { modelId });
      enter(car);
      tip(car, orientation);
      return { car };
    },
    'explosion-chain'({ count = 4, models = [DEFAULT_MODEL] }) {
      // Open plaza floor south of the shop row (z + 5): the outfitter, market and barber shells are solid from x - 12.9, and a car
      // spawned inside one is pushed through the floor and never burns out (C16 put shops on the old z + 4 row, 2026-12-05).
      if (!Array.isArray(models) || !models.length) throw new RangeError('Expected at least one vehicle model');
      const cars = Array.from({ length: length(count, 1, 12) }, (_, i) =>
        spawn([x - 13 + 2.43 * i, ground, z - 2], { modelId: models[i % models.length] }));
      player.teleport({ position: at(0, -15), yaw: 0 });
      for (const id of cars.slice(1)) damage(id, 0.55);
      damage(cars[0], 0.61);
      return { cars };
    },
    'explosion-blast'({ distances = [3, 5, 9] }) {
      if (!Array.isArray(distances) || distances.length < 1 || distances.length > 4 ||
          distances.some(distance => !Number.isFinite(distance) || distance < 3 || distance > 12)) {
        throw new RangeError('Expected one to four distances from 3 to 12 metres');
      }
      const car = spawn();
      player.teleport({ position: at(0, -11), yaw: 0 });
      const people = hooks.placePeople(distances.map(distance => at(distance)));
      damage(car, 0.61);
      return { car, people, distances };
    },
    'pedestrian-crossing'() {
      const intersection = lifeTest.crosswalk();
      const { id, from, to } = hooks.placeCrossing(intersection);
      player.teleport({ position: from, yaw: Math.atan2(to[0] - from[0], to[2] - from[2]) });
      return { id, intersection, from, to, phase: life.phase(intersection) };
    },
    'simultaneous-hits'({ count = 8 }) {
      player.teleport({ position: at(0, -7), yaw: 0 });
      const positions = Array.from({ length: length(count, 1, 12) }, (_, i) => at((i % 6 - 2.5) * 1.1, Math.floor(i / 6) * 1.4));
      const people = hooks.hitPeople(positions, hooks.combat.clock());
      return { people, effects: effects() };
    },
    'seated-death'() {
      const car = spawn();
      enter(car);
      hooks.combat.hitPlayer(200, 'shot');
      return { car };
    },
    'wanted-level'({ stars = 1 }) {
      return { wanted: lifeTest.wanted(length(stars, 0, 5)) };
    },
    'traffic-car'({ role = 'civilian', flat = false, wheel = 'FL', modelId = role === 'police' ? undefined : DEFAULT_MODEL }) {
      if (!['civilian', 'police'].includes(role)) throw new RangeError('Expected civilian or police');
      if (!WHEEL_NAMES.includes(wheel)) throw new RangeError('Unknown wheel');
      vehicleModel(modelId);
      if (role === 'police') lifeTest.wanted(1);
      // The shooter stands 4.7 m off the car's FL side, which is its kerb. Since T2 that kerb is lined with parked cars, so the
      // fixture keeps the kerb beside the next 20 m of the car's path clear (a parking exclusion, as a loading zone is: the parking
      // layer retires those cars on its next scan) and starts the car where nothing else (a lamp, a post, another car) stands
      // between that spot, or the chase camera behind it, and the FL tire over the 16 m it drives.
      let car, pose, out, kerb;
      for (const along of LINE_OF_FIRE_STARTS) {
        if (car) { lifeTest.remove(car); trafficIds.delete(car); }
        car = lifeTest.traffic({ x, z: z - city.grid.pitch / 2 + 3.5 }, role, { modelId, along });
        trafficIds.add(car);
        pose = hooks.vehicles.read(car);
        out = new Vector3(-1, 0, 0).applyQuaternion(new Quaternion().fromArray(pose.quaternion));
        kerb = kerbCorridor(pose, out);
        if (lineOfFire(car, pose, out, kerb)) break;
        if (along === LINE_OF_FIRE_STARTS.at(-1)) throw new Error('No start on the lane by the yard has a clear line of fire to its kerb');
      }
      vehicles.parking.registerExclusions(LINE_OF_FIRE_KERB, kerb);
      const [px, py, pz] = new Vector3().fromArray(pose.position).addScaledVector(out, 4.7).toArray();
      const floor = physics.raycast([px, py + 1, pz], [px, py - 1, pz], { mask: COLLISION.city });
      const shootFrom = floor?.point ?? [px, py, pz];
      player.teleport({ position: shootFrom, yaw: Math.atan2(-out.x, -out.z) });
      if (flat) hooks.vehicles.flatTire(car, wheel);
      return { car, role, wheel, shootFrom };
    },
    'traffic-flat'({ wheel = 'FL', modelId = DEFAULT_MODEL }) {
      return setups['traffic-car']({ flat: true, wheel, modelId });
    },
  };

  // Clear 2D lines from the shooter's spot and from the chase camera 4 m behind it to the FL tire as the car drives 0-16 m on.
  // Exclusion circles along the kerb between the car's path and the shooter, from 4 m behind the car to 20 m ahead of it.
  function kerbCorridor(pose, out) {
    const [cx, , cz] = pose.position;
    const ahead = new Vector3(0, 0, 1).applyQuaternion(new Quaternion().fromArray(pose.quaternion));
    const circles = [];
    for (let d = -4; d <= 20; d += 2) circles.push({ x: cx + ahead.x * d + out.x * 2.8, z: cz + ahead.z * d + out.z * 2.8, r: 1.6, fit: true });
    return circles;
  }

  function lineOfFire(id, pose, out, kerb) {
    const [cx, , cz] = pose.position;
    const ahead = new Vector3(0, 0, 1).applyQuaternion(new Quaternion().fromArray(pose.quaternion));
    const band = box => box.center[1] - box.size[1] / 2 < 2.6 && box.center[1] + box.size[1] / 2 > 0.2;
    // a parked car on a kerb slot the corridor excludes is retired by the parking layer before the shot
    const cleared = carId => {
      const slot = vehicles.parking.manages(carId) && vehicles.parking.slotOf(carId);
      return Boolean(slot) && slot.kind === 'curb' && kerbBlocked(slot, kerb);
    };
    const cars = vehicles.combatCars.filter(car => car.id !== id && car.position && !cleared(car.id)).map(car => ({ center: car.position,
      size: vehicleModel(car.modelId ?? DEFAULT_MODEL).definition.dimensionsM, orientation: car.quaternion }));
    const obstacles = [...solids().filter(band), ...cars];
    const from = [4.7, 8.7].map(metres => [cx + out.x * metres, cz + out.z * metres]);
    if (solids().some(box => band(box) && insideAny([box], from[0][0], 0.5, from[0][1], 1.5, 0.6))) return false;
    for (let d = 0; d <= 16; d += 2) {
      const tire = [cx + ahead.x * (d + 1.4) + out.x * 0.9, cz + ahead.z * (d + 1.4) + out.z * 0.9];
      if (from.some(start => obstacles.some(box => segmentHitsBox(start, tire, box, 0.15)))) return false;
    }
    return true;
  }

  function effects() {
    const state = combat.stats();
    return { ragdolls: state.pedestrians.ragdolls, particles: state.gore?.particles ?? 0,
      bloodDecals: state.gore?.splats ?? 0, effects: state.effects, vehicleEffects: state.vehicles, limits: state.quality };
  }

  function frameTimes() {
    const ordered = [...intervals].sort((a, b) => a - b);
    const at = quantile => ordered[Math.ceil(ordered.length * quantile) - 1] ?? null;
    return { samples: ordered.length, medianMs: at(0.5), p95Ms: at(0.95), maxMs: at(1) };
  }

  function wheelPoint(id, wheel) {
    const index = WHEEL_NAMES.indexOf(wheel);
    const car = hooks.vehicles.read(id);
    if (!car || index === -1) throw new RangeError('Unknown vehicle or wheel');
    return wheelHub(car, index);
  }

  const api = {
      run(name, options = {}) {
        if (!Object.hasOwn(setups, name)) throw new RangeError(`Unknown scenario ${name}`);
        reset();
        return setups[name](options);
      },
      reset,
      // Report crimes for `stars` at the player's position, keeping the fixtures (the 'wanted-level' scenario resets them first).
      setWanted: stars => lifeTest.wanted(length(stars, 0, 5)),
      // Give a placed car speed along +z (the scratch smoke's launched scrape); not a scenario, because run() resets the fixtures first.
      scratchLaunch({ car, speedKmh = 40, drift = 0.35 }) {
        const pose = hooks.vehicles.read(car);
        hooks.vehicles.pose(car, { position: pose.position, quaternion: [0, 0, 0, 1], linear: [drift, 0, speedKmh / 3.6], angular: [0, 0, 0] });
        wake();
      },
      benchmarkAction({ ignite = false } = {}) {
        if (benchmark?.walk) player.teleport({ position: benchmark.walk, yaw: 0 });
        else if (benchmark?.drive) drivingLeg(benchmark.drive);
        else if (benchmark?.burn) {
          hooks.combat.reset({ resetEffects: false });
          if (ignite && benchmark.burn.length) damage(benchmark.burn.shift(), 0.61);
        }
        else throw new Error('No action is available for this benchmark fixture');
        wake();
      },
      benchmarkContinuousRender() {
        benchmark ??= {};
        benchmark.continuous = true;
        wake();
      },
      player() {
        const { health, armor, dead, hospital } = combat.stats();
        return { ...player.getPose(), health, armor, dead, hospital, car: vehicles.current?.id ?? null,
          entry: vehicles.carjack, transfer: vehicles.transfer ?? null, message: message() };
      },
      car: hooks.vehicles.read,
      damageDebris: hooks.vehicles.damageDebris,
      impactDamage: hooks.vehicles.impactDamage,
      // Crash fixtures: cars are only placed and given a velocity; contacts and damage are the physics' own.
      // Test photography: a fixed camera that ignores the follow rig (the avatar can stand behind it, out of shot).
      lookAt(eye, target) {
        view = { eye, target };
        wake();
      },
      // A test camera that rides on a car: `eye` and `at` are offsets in the car's frame (x right, y up, z forward), so a car that
      // drives on after a crash stays in shot.
      followCar(id, eye, at) {
        view = { follow: { id, eye, at } };
        wake();
      },
      clearLookAt() {
        view = undefined;
        wake();
      },
      // Player-view crash tests: set a car down at rest (setup only; the crash itself is driven with real keys).
      placeCar(id, position, yaw = 0) {
        hooks.vehicles.pose(id, { position, quaternion: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], linear: [0, 0, 0], angular: [0, 0, 0] });
        wake();
      },
      spawnCar(position, options) { const id = spawn(position, options); wake(); return id; },
      // B11: hold an empty car at a steady speed (m/s, 0 lets it go); the NPC driver's reaction to a moving carjack
      cruise(id, mps) { hooks.vehicles.cruise(id, mps); wake(); },
      jackReaction: kind => hooks.vehicles.jackReaction(kind),
      plaza: () => at(),
      // R7-8: named anchors (city/anchors.js), the same names in ?world=legacy and ?world=real. A smoke asks for a place by name and never types a
      // coordinate. `anchor` reads one (with an optional offset in metres), `goto` puts the player there, `carAt` sets a car down on it.
      world: city.real ? 'real' : 'legacy',
      anchors: () => JSON.parse(JSON.stringify(city.anchors ?? {})),
      anchor(name, { dx = 0, dz = 0 } = {}) {
        const found = city.anchors?.[name];
        if (!found) throw new RangeError(`Unknown anchor ${name}`);
        const [ax, ay, az] = found.position;
        return { name, kind: found.kind, yaw: found.yaw, ref: found.ref ?? null, look: found.look ? [...found.look] : null, position: [ax + dx, ay, az + dz] };
      },
      goto(name, { dx = 0, dz = 0, yaw } = {}) {
        const found = api.anchor(name, { dx, dz });
        player.teleport({ position: found.position, yaw: yaw ?? found.yaw });
        wake();
        return found;
      },
      carAt(name, options = {}) {
        const found = api.anchor(name);
        const id = spawn(found.position, { yaw: found.yaw, ...options });
        wake();
        return id;
      },
      // R7-8b: a point written relative to the legacy plaza block centre (24, 24), moved to this world's fixture-yard anchor (an identity in legacy). Smokes that
      // stage people and cars on open ground wrap their old literals in it; a place that is a SHOP asks for its own anchor instead (shop-market-counter ...).
      yard([px, py, pz], { dx = 0, dz = 0 } = {}) {
        const [ax, , az] = city.anchors['fixture-yard'].position;
        return [px - LEGACY_YARD[0] + ax + dx, py, pz - LEGACY_YARD[1] + az + dz];
      },
      launchCar(id, speed) {
        const { position, quaternion: [qx, qy, qz, qw] } = hooks.vehicles.read(id);
        const forward = new Vector3(0, 0, speed).applyQuaternion(new Quaternion(qx, qy, qz, qw));
        hooks.vehicles.pose(id, { position, quaternion: [qx, qy, qz, qw], linear: forward.toArray(), angular: [0, 0, 0] });
        hooks.vehicles.setControls(id, { throttle: 0, brake: 0, handbrake: false, gear: 1, steer: 0 });
      },
      // Street furniture (B8). Staging only places the car or the player; the smash itself is driven with real keys.
      props: props && {
        stats: () => props.stats(),
        list: kind => props.layout.props.filter(prop => !kind || prop.kind === kind).map(({ id, kind, x, z, yaw, tile }) => ({ id, kind, x, z, yaw, tile })),
        find(kind, [fx, fz] = [x, z], { skip = 0, minGap = 0 } = {}) {
          const sorted = props.layout.props.filter(prop => prop.kind === kind && Math.hypot(prop.x - fx, prop.z - fz) >= minGap)
            .sort((a, b) => Math.hypot(a.x - fx, a.z - fz) - Math.hypot(b.x - fx, b.z - fz));
          const prop = sorted[skip];
          return prop && { id: prop.id, kind: prop.kind, x: prop.x, y: prop.y, z: prop.z, yaw: prop.yaw, tile: prop.tile };
        },
        state(id) {
          const prop = props.smash.get(id);
          if (!prop) return null;
          let pose = null;
          props.smash.eachLoose((loose, p) => { if (loose.id === id) pose = { position: [...p.position], quaternion: [...p.quaternion] }; });
          return { id, kind: prop.kind, state: prop.state, x: prop.x, z: prop.z, pose };
        },
        // Sets the player's car down `run` metres short of the prop, on the road, aimed straight at it (a diagonal run across the kerb).
        stage(id, { run = 24, lateral = 6.2, side = 1 } = {}) {
          const prop = props.layout.props.find(item => item.id === id);
          const car = vehicles.current?.id;
          if (!prop || !car) throw new Error('Needs a prop id and a car the player sits in');
          const nx = Math.sin(prop.yaw), nz = Math.cos(prop.yaw);
          const start = [prop.x + nx * lateral + nz * run * side, 0.35, prop.z + nz * lateral - nx * run * side];
          const yaw = Math.atan2(prop.x - start[0], prop.z - start[2]);
          hooks.vehicles.pose(car, { position: start, quaternion: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], linear: [0, 0, 0], angular: [0, 0, 0] });
          wake();
          return { car, start, yaw, target: [prop.x, prop.z] };
        },
        // What stands in the way of the run `stage` would set up: static city (trees, bollards, poles, walls) that rays along the car's
        // middle and both sides meet short of the prop, and the props on that line that stop a car or stand in for the target: a
        // bollard (it never breaks) and one of the prop's own kind (a legacy fence stands in a row of three, 2.55 m apart along the
        // very line the run takes). A lamp, bin or bench on the way is not counted: the car breaks through it and still arrives (b8
        // real drove such runs at hydrant-17, bin-6 and bench-44 without a retry). An armed prop's body is looked through, by the
        // same rule. Empty: a clean run.
        runUp(id, { run = 24, lateral = 6.2, side = 1, halfWidth = 1.1 } = {}) {
          const prop = props.layout.props.find(item => item.id === id);
          if (!prop) throw new Error('Unknown prop');
          const nx = Math.sin(prop.yaw), nz = Math.cos(prop.yaw);
          const sx = prop.x + nx * lateral + nz * run * side, sz = prop.z + nz * lateral - nx * run * side;
          const dx = prop.x - sx, dz = prop.z - sz, length = Math.hypot(dx, dz);
          const ux = dx / length, uz = dz / length, end = length - 2; // stops short of the prop's own body (a fence is 2.4 m long)
          const blocked = [];
          for (const offset of [-halfWidth, 0, halfWidth]) {
            const ox = sx - uz * offset, oz = sz + ux * offset;
            for (let from = 0, tries = 0; from < end && tries < 6; tries++) {
              const hit = physics.raycast([ox + ux * from, 0.7, oz + uz * from], [ox + ux * end, 0.7, oz + uz * end], { mask: COLLISION.city });
              if (!hit) break;
              if (hit.handle?.userData?.smashable === undefined) {
                blocked.push({ kind: 'static', point: hit.point.map(value => Math.round(value * 100) / 100) });
                break;
              }
              from += hit.distanceM + 0.8; // past the armed prop (the widest is a 1.8 m bench seen end on)
            }
          }
          for (const other of props.layout.props) {
            if (other.id === id || (other.kind !== 'bollard' && other.kind !== prop.kind)) continue;
            const t = Math.max(0, Math.min(end, (other.x - sx) * ux + (other.z - sz) * uz));
            if (Math.hypot(other.x - sx - ux * t, other.z - sz - uz * t) < halfWidth + 0.6) blocked.push({ kind: other.kind, id: other.id });
          }
          return { start: [sx, sz], blocked };
        },
        // Stands the player `distance` metres from the prop on the road side, facing it.
        stand(id, { distance = 7, side = 0 } = {}) {
          const prop = props.layout.props.find(item => item.id === id);
          if (!prop) throw new Error('Unknown prop');
          const nx = Math.sin(prop.yaw), nz = Math.cos(prop.yaw);
          const start = [prop.x + nx * distance + nz * side, prop.y + 0.1, prop.z + nz * distance - nx * side];
          const yaw = Math.atan2(prop.x - start[0], prop.z - start[2]);
          player.teleport({ position: start, yaw });
          wake();
          return { start, yaw, target: [prop.x, prop.z] };
        },
        reset() { props.reset(); wake(); },
        jets: () => { const out = []; props.view.eachJet((id, jet, left) => out.push({ id, x: jet.x, z: jet.z, left })); return out; },
      },
      visualStats: hooks.vehicles.visualStats,
      scratchInfo: hooks.vehicles.scratchInfo,
      scratchPool: hooks.vehicles.scratchPool,
      scratchAdd: hooks.vehicles.scratchAdd,
      dentField: hooks.vehicles.dentField,
      vehicleMaterials: hooks.vehicles.materials,
      partCentres: hooks.vehicles.partCentres,
      setHidden: hooks.vehicles.setHidden,
      visualLod: hooks.vehicles.visualLod,
      drawnAt: hooks.vehicles.drawnAt,
      setDamageStage: hooks.vehicles.setDamageStage,
      seat: hooks.vehicles.entry,
      approachSeat(id, seat) { approach(id, seat); },
      approachPart(id, part) {
        const point = hooks.vehicles.partPoint(id, part);
        const [cx, , cz] = hooks.vehicles.read(id).position;
        const yaw = Math.atan2(cx - point[0], cz - point[2]);
        player.teleport({ position: [point[0] - 0.2 * Math.sin(yaw), point[1], point[2] - 0.2 * Math.cos(yaw)], yaw });
      },
      openPart(id, part, fraction = 1) { return hooks.vehicles.setPart(id, part, fraction); },
      putCargo: id => hooks.vehicles.cargo(id, false),
      takeCargo: id => hooks.vehicles.cargo(id, true),
      inventory: combat.inventory.capture,
      // W2: the loadout API, for smoke setup and for reading the mounted parts back.
      arsenal: combat.arsenal,
      person: hooks.readPerson,
      // L1: far cars and people as impostors (baked looks, instances, draws, atlas bytes); null on a build without them.
      lod: () => ({ cars: vehicles.impostors ?? null, people: hooks.farPeople?.() ?? null }),
      clearTraffic: (x, z, radius) => lifeTest.removeNear(x, z, radius),
      meleeTargets: hooks.placePeople,
      pedestrians: () => combat.stats().pedestrians,
      effects,
      emergency: hooks.emergency,
      frameTimes,
      wanted: () => life.debug().wanted,
      crime: lifeTest.crime,
      parked: () => ({
        targets: vehicles.parkedTargets().filter(({ lane }) => lane).map(({ id }) => id),
        population: vehicles.parkedPopulation(),
        kerb: vehicles.kerbVehicleIds(), slots: vehicles.parkedSlots(),
      }),
      // Street parking (game/parking): the manager's counts plus every car it holds, with where each one stands.
      parking: () => ({ ...vehicles.parking.stats(), cars: vehicles.parking.liveCars().map(car => ({ ...car,
        position: vehicles.trafficState(car.id)?.position, tier: vehicles.trafficState(car.id)?.tier,
        slotPosition: vehicles.parking.registry.get(car.slot)?.position })) }),
      parkingSlots: (x, z, radius = 40) => vehicles.parking.registry.near(x, z, radius).map(({ slot, distance }) =>
        ({ id: slot.id, kind: slot.kind, district: slot.district, position: slot.position, yaw: slot.yaw, distance,
          occupant: vehicles.parking.occupantAt(slot.id), car: vehicles.parking.carAt(slot.id) })),
      quickSave: () => vehicles.quickSave(),
      quickLoad: () => vehicles.quickLoad(),
      crossing(intersection) {
        return { phase: life.phase(intersection), traffic: lifeTest.crossingTraffic(intersection), start: crossingStart ?? null };
      },
      buildingAt(point) {
        const box = buildingBoxAt(buildings(), point);
        return box && { x: box.center[0], z: box.center[2], width: box.size[0], depth: box.size[2], height: box.size[1], yawed: !!box.orientation };
      },
      // R7-8b: a straight run out of the yard for the crash smokes, from the static collision layout and the street props, the
      // same way in both worlds (src/game/runway.js): `{ kind: 'park' }` for a run-up into a parked car on pavement, `{ kind: 'wall' }`
      // for a run-up into a building wall. Yard offsets along the line, like the fixtures take.
      runway(options = {}) {
        if (!collision) throw new Error('No collision layout for the runway search');
        return findRunway(city, collision, { yard: [x, z], ground, ...(props ? { props: props.layout.props } : {}), ...options });
      },
      // SMOKE-FIX: the first solid thing on a straight line, any collision group (walls, kerbs, props, parked and moving cars, people). `buildingAt`
      // only knows the legacy block buildings; the real city's buildings are B9 sites, so a smoke that needs a clear run at a wall asks the physics.
      rayFirst(from, to) {
        const hit = physics.raycast(from, to);
        return hit && { point: hit.point, distanceM: hit.distanceM, surface: hit.surface, vehicle: hit.handle?.userData?.vehicleId ?? null,
          person: hit.handle?.userData?.pedestrianId ?? null };
      },
      // axis-aligned footprints only (the consumers walk their faces along the world axes)
      buildingRects: () => buildings().filter(box => !box.orientation)
        .map(({ center: [x, , z], size: [width, height, depth] }) => ({ x, z, width, depth, height })),
      wheelPoint,
      tireVisualScale: hooks.vehicles.tireVisualScale,
      flatTire: hooks.vehicles.flatTire,
      aimAt(point) {
        tracking = undefined;
        combat.aimAt(point);
      },
      trackWheel(id, wheel) {
        combat.aimAt(wheelPoint(id, wheel));
        tracking = { id, wheel };
      },
  };

  return {
    api,
    get benchmarkRendersContinuously() { return Boolean(benchmark?.lineup || benchmark?.continuous); },
    updateBenchmarkCamera(camera) {
      if (view?.follow) {
        const car = hooks.vehicles.read(view.follow.id);
        if (car) {
          const [qx, qy, qz, qw] = car.quaternion;
          const yaw = Math.atan2(2 * (qw * qy + qx * qz), 1 - 2 * (qy * qy + qx * qx)), sin = Math.sin(yaw), cos = Math.cos(yaw);
          const world = ([x, y, z]) => [car.position[0] + x * cos + z * sin, car.position[1] + y, car.position[2] - x * sin + z * cos];
          camera.position.set(...world(view.follow.eye));
          camera.lookAt(...world(view.follow.at));
          return true;
        }
      } else if (view) {
        camera.position.set(...view.eye);
        camera.lookAt(...view.target);
        return true;
      }
      if (!benchmark?.lineup) return false;
      camera.position.set(x - 1, ground + 3.4, z - 9.5);
      camera.lookAt(x, ground + 0.8, z + 1.7);
      return true;
    },
    trackAim() {
      if (!tracking) return false;
      const car = hooks.vehicles.read(tracking.id);
      if (!car) return false;
      combat.aimAt(wheelHub(car, WHEEL_NAMES.indexOf(tracking.wheel)));
      return true;
    },
    recordFrame(time) {
      if (lastFrame !== undefined) {
        if (intervals.length === 240) intervals.shift();
        intervals.push(time - lastFrame);
      }
      lastFrame = time;
    },
  };
}
