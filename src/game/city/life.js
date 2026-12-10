import * as THREE from 'three';
import { REAL_TRAFFIC_WEIGHTS } from './scale.js';
import { createRng } from '../../vendor/extensions/ai/math.js';
import { TRAFFIC_QUALITY, CARJACK_SPEED, createTrafficSystem, signalOffset, signalPhase } from '../../systems/traffic/index.js';
import { projectArc, sampleArc } from '../../systems/traffic/graph.js';
import { createWantedSystem, WANTED_QUALITY } from '../../systems/wanted/index.js';
import { CRIME_QUALITY, createCrimeSystem, playerDemand } from '../../systems/crime/index.js';
import { COLLISION } from '../physics.js';
import { nearestHit } from '../combat/resolve.js';
import { traceVehicle } from '../vehicles/trace.js';
import { trafficModel, trafficPaint, trafficProfile, trafficRear, vehicleModel } from '../vehicles/catalog.js';
import { ENTER_MAX } from '../vehicles/moving-transfer.js';
import { stopped, updateTrafficRecovery } from '../vehicles/interaction.js';
import { createTrafficProxies } from '../vehicles/traffic-proxy.js';
import { PROXY_RANGE } from '../../systems/traffic/model.js';
import { createCrimeWorld, HEAVY_KG } from './crime-world.js';
import { createLifeView } from './life-view.js';
import { createEmergencyDispatch } from '../emergency/dispatch.js';
import { createPoliceResponse } from './police-response.js';

const asPoint = ([x, y, z]) => ({ x, y, z });
const asArray = ({ x, y = 0, z }) => [x, y, z];
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const direction = new THREE.Vector3();

export function createVisibility(camera) {
  return point => {
    const dx = point.x - camera.position.x, dz = point.z - camera.position.z;
    const length = Math.hypot(dx, dz);
    if (length < 8) return true;
    camera.getWorldDirection(direction);
    const facing = Math.hypot(direction.x, direction.z);
    const horizontal = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * camera.aspect);
    return (dx * direction.x + dz * direction.z) >= Math.cos(horizontal / 2 + 0.23) * length * facing;
  };
}

/** The road point in front of the station nearest to `at` (within 520 m), for a real city's police dispatch. */
function nearestStation(stations, at) {
  let best = null, bestDistance = 520;
  for (const station of stations ?? []) {
    if (station.kind !== 'police') continue;
    const d = Math.hypot(station.x - at.x, station.z - at.z);
    if (d < bestDistance) { best = { x: station.road[0], z: station.road[1] }; bestDistance = d; }
  }
  return best;
}

export async function createCityLife({ city, scene, renderer, vehicles, combat, physics, host, scheduler, assetsURL, signal, visibleAt, test, onRoute,
  telemetry, requestShadow }) {
  const view = await createLifeView({ scene, renderer, vehicles, city, assetsURL, signal });
  // The sweep is not gated on `active`: with the game paused or the pointer lock lost the traffic stops but the player's car still rolls
  // and must not pass through the frozen cars. It only runs inside physics steps, so a still world costs nothing.
  const trafficProxies = createTrafficProxies({ physics, nearby: () => proxiesOff ? [] : [...traffic.cars].filter(car =>
    !car.physics && !car.proxy && dist(car.pose, watched) < PROXY_RANGE - 15) });
  const proxiesOff = typeof location !== 'undefined' && new URLSearchParams(location.search).get('trafficProxies') === 'off';
  const pedestrians = combat.pedestrians;
  // A car that is about to get a body of its own drops its proxy collider first (the two would overlap).
  const release = car => { if (car.proxy) { trafficProxies.remove(car.id); car.proxy = false; } };
  const traffic = createTrafficSystem({
    graph: city.laneGraph, parallelSpacing: 2.65, groupedJunctions: Boolean(city.real), classWeights: city.real ? REAL_TRAFFIC_WEIGHTS : undefined, scheduler, random: createRng(city.seed + 1992).next, emit: host.emit, onRoute, telemetry,
    laneOffsets: lane => vehicles.curbLanes.has(lane.id) ? [-1.25] : undefined,
    // R7-7b: a real city stretches the dispatch windows and sends police from its nearest station (undefined for the legacy city).
    dispatch: city.dispatch && { ...city.dispatch, station: at => nearestStation(city.policeStations, at) },
    adapter: {
      idAvailable: vehicles.trafficIdAvailable,
      profile: trafficProfile,
      visible: visibleAt,
      loaded: city.isLoaded,
      attach: (car, tier) => {
        // T1 transit: buses are drawn by the transit layer and stay on their rail (a stand-in collider), never a physics body.
        if (car.role === 'bus') return false;
        const had = car.proxy;
        // The body appears where the stand-in is, not where the rail says: a car the player is already touching must not get a body
        // that overlaps the player's car (the pop-out threw the rammer onto the car's roof once in 20 trials, LOW, 60 km/h).
        const standIn = had ? trafficProxies.pose(car.id) : null;
        if (standIn) Object.assign(car.pose, { x: standIn.x, z: standIn.z, yaw: standIn.yaw });
        release(car);
        const attached = vehicles.attachTraffic(car, tier, trafficPaint(car));
        // A refused attach leaves the car on its rail: it keeps its stand-in instead of becoming a ghost.
        if (attached === false && had && !proxiesOff) car.proxy = trafficProxies.add(car);
        return attached;
      },
      detach: (car, reason) => reason === 'abandon' ? vehicles.abandonTraffic(car) : vehicles.detachTraffic(car),
      // ?trafficProxies=off restores the old behaviour (bodies only for the nearest few cars) for before/after comparisons.
      proxy: proxiesOff ? undefined : (car, on) => on ? trafficProxies.add(car) : trafficProxies.remove(car.id),
      read: vehicles.trafficPose,
      control: vehicles.controlTraffic,
      held: vehicles.holdTraffic,
      crossing: pedestrians.crossing,
      pullOut: viewer => crimeWorld.pullOutParked(viewer),
      stopped: car => stopped(vehicles.trafficState(car.id)),
      recover(car, now) {
        const { tipped, ready } = updateTrafficRecovery(car, vehicles.trafficState(car.id), now);
        if (!tipped) return false;
        traffic.collision(car.id, now + 1);
        if (ready) vehicles.recover(car.id);
        return true;
      },
    },
  });
  const wanted = createWantedSystem({ rangeScale: city.policeScale ?? 1, emit: host.emit, onReport(witness, until) { pedestrians.report(witness.id, until); } });
  const units = new Map(), blockers = new Map(), policeBodies = new Map();
  const response = createPoliceResponse({ scene, city, traffic, scheduler, vehicles, physics, wanted, emit: host.emit, requestShadow });
  const { roadblocks } = response;
  const raceDrivers = new Set();
  const testPatrols = test && new Set();
  let observedCar = null;
  let time = 0, quality = 'MEDIUM', enabled = true, active = false, rendered = {};
  let visibleTraffic = false, visibleTrafficMotion = false, visibleResponse = false;
  let nextSoundTraffic = -Infinity;
  let nextDispatch = 0, nextSiren = 0, arrived = 0, nextGraphics = -Infinity, lastWasActive = false;
  let previousObserver = { x: Infinity, z: Infinity }, visualMs = 0, visualCalls = 0;

  function lineOfSight(a, b) {
    return !physics.raycast([a.x, (a.y ?? 0) + 1.55, a.z], [b.x, (b.y ?? 0) + 1.15, b.z], { mask: COLLISION.city });
  }

  function suspectVehicle(id) {
    const drive = vehicles.current;
    if (!drive || id !== undefined && drive.id !== id) return { vehicle: id === undefined ? undefined : vehicles.identity(id) };
    const [x, , z] = drive.linear;
    return { vehicle: vehicles.identity(), heading: Math.hypot(x, z) > 2 ? Math.atan2(x, z) : vehicles.heading };
  }

  function witnesses(position, exclude, radius = 30) {
    return scheduler.spatial.query(position.x, position.z, radius, person =>
      person.kind === 'pedestrian' && !person.agent.dead && person.id !== exclude && lineOfSight(person.agent.position, position))
      .map(person => ({ id: person.id, delay: person.guard ? 0.35 : 1.25 + person.rng.next() * 0.65 }));
  }

  // Officers and police cars (the player's pursuit and ambient incident units) who can see a point.
  function officerReports(at) {
    return [
      ...pedestrians.officers,
      ...[...units.values()].map(({ actor }) => ({ id: actor.id, position: actor.pose })),
      ...crimeWorld.unitPositions(),
    ].filter(unit => dist(unit.position, at) < 33 && lineOfSight(unit.position, at))
      .map(unit => ({ id: unit.id, delay: 0.32, official: true }));
  }

  // Ambient crime: NPC criminals, witnesses and a share of the police pool. It never calls wanted.crime().
  let watched = { x: 0, z: 0 };
  const crimeWorld = createCrimeWorld({
    city, traffic, pedestrians, vehicles, host, visibleAt, lineOfSight, witnesses, officerReports,
    time: () => time, observer: () => watched, quality: () => quality,
    pool() {
      const capacity = WANTED_QUALITY[quality].units;
      return { capacity, playerDemand: playerDemand(wanted.stars, capacity), playerHeld: units.size + (testPatrols?.size ?? 0) };
    },
    // Called when the player's wanted level takes a unit back; false when nobody wants it.
    release(actor) {
      if (!wanted.stars) return false;
      units.set(actor.id, { actor, onFoot: false, deployed: false, dispatchedAt: time });
      return true;
    },
  });
  // The real city's police ranges stretch for its 200 m blocks for ambient incidents too, not only for the player's wanted level.
  const crimes = createCrimeSystem({ world: crimeWorld, emit: host.emit, seed: city.seed + 7001, quality, rangeScale: city.policeScale ?? 1 });

  let lastVandalism = -Infinity;
  function crime(type, position, candidates, exclude, carId) {
    if (!enabled) return;
    const at = asPoint(position);
    const observer = vehicles.target;
    const nearPolice = officerReports(at);
    const reports = [...nearPolice, ...(candidates ?? witnesses(at, exclude))];
    // The occupied victim is the witness once safely out of the car.
    if (type !== 'gunshot' && type !== 'breakIn' && type !== 'killing' && dist(at, observer) < 5 && exclude) {
      reports.push({ id: exclude, delay: 2.05 });
    }
    wanted.crime(type, at, reports, time, suspectVehicle(carId));
  }

  function removePolice() {
    for (const id of units.keys()) traffic.remove(id, 'stand-down');
    units.clear();
    response.clear();
    pedestrians.clearOfficers();
    nextDispatch = 0;
  }

  function updatePolice(observer, now, dt) {
    const positions = pedestrians.officers;
    for (const [id, unit] of units) {
      if (!traffic.get(id)) { units.delete(id); continue; }
      if (!unit.onFoot) positions.push({ id, position: unit.actor.pose, range: 48 });
    }
    const aerial = response.contact(wanted.lastSeen);
    if (aerial) positions.push(aerial);
    wanted.tick(now, { position: observer, ...suspectVehicle(), units: positions,
      visible: (unit, at) => unit.visible ? unit.visible(at) : lineOfSight(unit.position, at),
      validWitness: witness => witness.official || pedestrians.validWitness(witness.id) &&
        (witness.generation === undefined || witness.generation === pedestrians.generation(witness.id)) });
    const stars = wanted.stars;
    if (!stars) {
      if (units.size || roadblocks.size || response.moving) removePolice();
      return;
    }
    const config = WANTED_QUALITY[quality];
    const target = wanted.lastSeen ?? observer;
    if (stars < 4) {
      for (const [id, unit] of units) {
        if (!unit.heavy) continue;
        traffic.remove(id, 'stand-down');
        units.delete(id);
      }
    }
    if (wanted.state !== 'cooling' && now >= nextDispatch) {
      const ideal = playerDemand(stars, config.units);
      const heavy = stars >= 4 && ![...units.values()].some(unit => unit.heavy);
      const replace = heavy && units.size >= ideal && [...units.values()].find(unit => !unit.onFoot);
      const free = units.size + (testPatrols?.size ?? 0) < ideal;
      // A test patrol reserves this slot until entry starts and it joins units.
      if (free || replace) {
        const actor = heavy ? traffic.dispatch(target, target, 'police', { modelId: 'tolvan_box' })
          : crimeWorld.lend(target) ?? traffic.dispatch(target, target);
        if (actor) {
          if (replace) {
            traffic.remove(replace.actor.id, 'heavy-relief');
            units.delete(replace.actor.id);
          }
          units.set(actor.id, { actor, onFoot: false, deployed: false, dispatchedAt: now, heavy });
          host.emit('police:dispatched', { id: actor.id, modelId: trafficModel(actor), stars, heavy, position: asArray(actor.pose) });
        }
      }
      nextDispatch = now + (units.size > 1 ? 2.5 : 1);
    }
    response.update(now, observer, target, stars, wanted.heading, quality);
    let siren;
    for (const unit of units.values()) {
      if (unit.onFoot) continue;
      const car = unit.actor;
      if (car.abandoning) continue;
      const distance = dist(car.pose, observer);
      if (distance < 70 && (!siren || distance < dist(siren.pose, observer))) siren = car;
      if (wanted.state === 'cooling') continue;
      if (unit.retargetAt == null || now >= unit.retargetAt) {
        const heading = wanted.heading;
        const goal = wanted.state === 'pursuit' && heading !== undefined
          ? { x: target.x + Math.sin(heading) * 14, y: target.y, z: target.z + Math.cos(heading) * 14 } : target;
        const lane = traffic.approachLane(car.id, goal);
        if (lane) traffic.retarget(car.id, lane.id);
        unit.retargetAt = now + 1.2;
      }
      const onLevel = Math.abs((car.pose.y ?? 0) - (target.y ?? 0)) < 2.7;
      const closeToScene = onLevel && (Math.min(distance, dist(car.pose, target)) < 22 || now - unit.dispatchedAt > 6 &&
        Math.min(distance, dist(car.pose, target)) < 32 && lineOfSight(car.pose, target));
      if (!unit.deployed && closeToScene) {
        unit.deployed = true;
        arrived++;
        host.emit('police:arrived', { id: car.id, position: asArray(car.pose), distance, stars });
      }
      if (unit.deployed && (!vehicles.driving || Math.abs(vehicles.current.speed) < 1.2) && !vehicles.holdTraffic(car) &&
          (car.speed < 3.2 || now - unit.dispatchedAt > 16) &&
          pedestrians.officers.length < config.officers && distance < 35) {
        const { pose } = car;
        const point = [pose.x - Math.cos(pose.yaw) * 1.84, (pose.y ?? 0) + 0.1, pose.z + Math.sin(pose.yaw) * 1.84];
        const id = pedestrians.occupant(point, now, 'officer', asArray(target));
        if (id) {
          traffic.makeStationary(car.id);
          unit.onFoot = true;
          host.emit('police:on-foot', { id, vehicleId: car.id, position: point });
        }
      }
    }
    if (siren && now >= nextSiren) {
      nextSiren = now + 1.3;
      host.emit('police:siren', { id: siren.id, pose: siren.pose, dt });
    }
  }

  const offs = [
    scheduler.register('wanted', {
      rate: () => wanted.active || units.size || response.moving ? WANTED_QUALITY[quality].hz : 0,
      update: (dt, now, { observer }) => updatePolice(observer, now, dt),
    }),
    scheduler.register('crime', {
      rate: context => crimes.active || crimeWorld.busy ? CRIME_QUALITY[quality].hz
        : context.active && CRIME_QUALITY[quality].concurrent && crimes.rate > 0 ? 1 : 0,
      update(dt, now, context) {
        crimes.tick(now, { running: context.active });
        crimeWorld.tick(now);
      },
    }),
    scheduler.register('parked-cars', {
      rate: context => context.lodDirty || context.active || vehicles.active || vehicles.parkingBusy ? (context.active ? 10 : 5) : 0,
      update(dt, now, context) {
        vehicles.updateLOD(context.observer, quality, now);
        context.didLOD = true;
      },
    }),
    host.on('combat:shot', detail => {
      crime('gunshot', detail.position, detail.witnesses);
      const at = asPoint(detail.position);
      for (const car of scheduler.spatial.query(at.x, at.z, 42,
        item => item.kind === 'traffic' && item.role === 'civilian')) {
        if (detail.id === car.id || dist(at, car.pose) < 24 && lineOfSight(at, car.pose)) traffic.react(car.id, 'flee');
      }
      if (detail.id && traffic.get(detail.id)?.role === 'police') {
        crime('policeAssault', detail.position, [{ id: detail.id, official: true, delay: 0.5 }]);
      }
    }),
    host.on('combat:pedestrian-hit', detail => {
      if (!detail.causedByPlayer || detail.report === false) return;
      const at = vehicles.target;
      const candidates = detail.police ? [{ id: detail.id, official: true, delay: 0.45 }] : undefined;
      crime(detail.police ? 'policeAssault' : detail.health ? 'assault' : 'killing', asArray(at), candidates, detail.id);
    }),
    host.on('vehicle:pedestrian-hit', detail => {
      if (detail.id !== vehicles.current?.id || !detail.other?.userData.pedestrianId) return;
      const id = detail.other.userData.pedestrianId;
      const actor = pedestrians.stats(time).actors.find(person => person.id === id);
      if (!actor) return;
      crime(actor.police ? 'policeAssault' : actor.health ? 'assault' : 'killing', asArray(vehicles.target),
        actor.police ? [{ id, official: true, delay: 0.5 }] : undefined, id);
    }),
    host.on('vehicle:impact', detail => {
      traffic.collision(detail.id, time + 2.4);
      // A rail car the player ran into stops too (its solid stand-in would otherwise keep shoving the player's car down the lane).
      if (detail.other?.userData?.trafficProxy) traffic.collision(detail.other.userData.vehicleId, time + 2.4);
      if (detail.point && detail.speed > 5.2) pedestrians.hear(detail.point, Math.min(37, detail.speed * 2.9), time, 'impact');
    }),
    host.on('combat:fuel-leak', ({ id }) => traffic.collision(id, time + 7)),
    // A shot-out or burning ambient suspect car stops and its driver bails: the incident turns into a foot chase.
    host.on('vehicle:seated', detail => {
      const drive = vehicles.current;
      if (!city.real || !drive || drive.id !== detail.vehicleId) return;
      const at = drive.position, x = at?.x ?? at?.[0], z = at?.z ?? at?.[2];
      if (Number.isFinite(x) && Number.isFinite(z)) traffic.clearAhead({ x, z }, vehicles.heading);
    }),
    host.on('vehicle:engine-fire', detail => crimeWorld.disable(detail.id) || traffic.stopDamaged(detail.id)),
    host.on('vehicle:destroyed', detail => traffic.stopDamaged(detail.id)),
    host.on('vehicle:tire-punctured', detail => crimeWorld.disable(detail.id) || traffic.stopDamaged(detail.id)),
    host.on('vehicle:tire-flat', detail => crimeWorld.disable(detail.id) || traffic.stopDamaged(detail.id)),
    host.on('vehicle:tire-rim', detail => crimeWorld.disable(detail.id) || traffic.stopDamaged(detail.id)),
    host.on('vehicle:break-in', detail => crime('breakIn', detail.position)),
    // A car alarm is heard, not seen: anyone within earshot may report it, and officers nearby come to look. Alarms an NPC thief
    // sets off are ambience (they never raise the player's wanted level).
    host.on('vehicle:alarm', detail => {
      if (!detail.byPlayer || !detail.position) return;
      const at = asPoint(detail.position);
      const heard = scheduler.spatial.query(at.x, at.z, 38, person => person.kind === 'pedestrian' && !person.agent.dead)
        .slice(0, 2).map(person => ({ id: person.id, delay: person.guard ? 0.5 : 2 + person.rng.next() * 1.5 }));
      crime('carAlarm', detail.position, heard);
      pedestrians.hear(detail.position, 38, time, 'impact');
    }),
    // Property damage (B8) is a minor crime: a witnessed smash of a heavy prop (lamp post, hydrant, bench) by the player, at most one
    // report every few seconds, so ploughing down a row of lamps is a star and not an instant five.
    host.on('prop:smash', detail => {
      if (detail.owner !== 'player' || !detail.major || time - lastVandalism < 6) return;
      lastVandalism = time;
      crime('vandalism', detail.point);
    }),
    host.on('vehicle:abandoned', detail => {
      // The driver of a stolen car is the incident's suspect; no second driver steps out.
      if (crimeWorld.isSuspectCar(detail.id)) return;
      pedestrians.occupant(detail.exit, time, 'flee', detail.position);
      if (detail.passenger) pedestrians.occupant(detail.passenger, time, 'flee', detail.position);
      if (detail.rear) pedestrians.occupant(detail.rear, time, 'flee', detail.position);
    }),
    host.on('vehicle:carjacked', detail => {
      traffic.remove(detail.id, 'carjack');
      // An animated pull-out hands the pulled occupant over where the dragged body lands (vehicle:carjack-landed) and
      // the others where their own animated exit ends (vehicle:occupant-landed); occupants without a free stand-in get out
      // and run as the pulled one is released (detail.flee).
      for (const exit of detail.flee ?? []) pedestrians.occupant(exit, time, 'flee', detail.position);
      if (detail.animated) return;
      const witness = pedestrians.occupant(detail.exit, time, detail.fight ? 'fight' : 'carjack', detail.position, detail.look);
      crime(detail.police ? 'policeAssault' : 'carjack', detail.position, undefined, witness, detail.id);
    }),
    host.on('vehicle:carjack-landed', detail => {
      // The puppet already fell and got up: the pedestrian starts upright (flee or fight back), not knocked down again.
      const witness = pedestrians.occupant(detail.exit, time, detail.fight ? 'fight' : 'flee', detail.position, detail.look);
      crime(detail.police ? 'policeAssault' : 'carjack', detail.position, undefined, witness, detail.id);
    }),
    host.on('vehicle:occupant-landed', detail => pedestrians.occupant(detail.exit, time, 'flee', detail.position, detail.look)),
    // B11: a driver who floored it to shake off a runner keeps fleeing once traffic has the car back
    host.on('vehicle:jack-shaken', detail => { if (detail.reaction === 'floor') traffic.react(detail.vehicleId, 'flee'); }),
    host.on('vehicle:traffic-restored', detail => traffic.remove(detail.id, 'restored')),
    host.on('combat:player-respawned', () => { wanted.clear(); removePolice(); }),
  ];

  if (test) offs.push(host.on('vehicle:entry-started', ({ id }) => {
    if (!testPatrols.delete(id)) return;
    // Let the test exercise deployment during an active carjack.
    units.set(id, { actor: traffic.get(id), onFoot: false, deployed: true, dispatchedAt: time });
  }));

  // A rail traffic car the player can carjack. B11: a lone driver rolling at up to a sprint (ENTER_MAX) is pulled out on
  // the run, reached from further off the faster it goes (as vehicles' nearby()); a faster one comes back too, for the
  // 'too fast' prompt (speed), and is not attached.
  vehicles.setAmbientEntry((from, range) => {
    let best;
    const location = asPoint(from);
    for (const car of scheduler.spatial.query(location.x, location.z, 8,
      item => item.kind === 'traffic' && !item.physics && item.role !== 'roadblock' &&
        (item.speed <= CARJACK_SPEED || (item.speed <= ENTER_MAX * 2.5 && !item.passenger && !trafficRear(item))))) {
      const { x, z, yaw } = car.pose;
      const { driver } = vehicleModel(trafficModel(car));
      const [lateral, , longitudinal] = driver.entry;
      const entry = { x: x + lateral * Math.cos(yaw) + longitudinal * Math.sin(yaw),
        z: z - lateral * Math.sin(yaw) + longitudinal * Math.cos(yaw) };
      const distance = dist(location, entry);
      const reach = car.speed > CARJACK_SPEED ? range + Math.min(2.6, car.speed * 0.6) : range;
      if (distance >= reach || distance >= (best?.distance ?? Infinity) || !lineOfSight(location, entry)) continue;
      best = { actor: car, paint: trafficPaint(car), distance, speed: car.speed };
    }
    return best;
  });

  function syncObstacles(observer) {
    const current = vehicles.current?.id;
    const live = new Set();
    if (!vehicles.driving && !vehicles.spectating) {
      live.add('city:player');
      scheduler.spatial.set('city:player', observer.x, observer.z, { kind: 'player', obstacle: true, pose: observer });
    }
    for (const car of vehicles.obstacles) {
      const { id } = car;
      const pose = asPoint(car.position);
      live.add(id);
      let item = blockers.get(id);
      if (!item) blockers.set(id, item = { kind: '', obstacle: true, pose, speed: 0 });
      Object.assign(item, { kind: id === current ? 'player-car' : 'parked', pose, speed: Math.abs(car.speed) });
      scheduler.spatial.set(id, pose.x, pose.z, item);
    }
    if (!live.has('city:player')) scheduler.spatial.remove('city:player');
    for (const [id] of blockers) {
      if (live.has(id)) continue;
      blockers.delete(id);
      scheduler.spatial.remove(id);
    }
  }

  function syncPoliceBodies(observer) {
    for (const [id, body] of policeBodies) {
      const car = traffic.get(id);
      if (car && dist(car.pose, observer) < 52 && city.isLoaded?.(car.pose) !== false) continue;
      physics.remove(body);
      policeBodies.delete(id);
    }
    for (const id of [...roadblocks, ...[...units].filter(([, unit]) => unit.onFoot).map(([id]) => id)]) {
      const car = traffic.get(id);
      if (!car || policeBodies.has(id) || dist(car.pose, observer) > 38 || city.isLoaded?.(car.pose) === false) continue;
      const { x, y = 0, z, yaw } = car.pose;
      const { chassisSizeM, chassisOffsetM } = vehicleModel(trafficModel(car)).definition.dynamics;
      const quaternion = [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
      const position = new THREE.Vector3().fromArray(chassisOffsetM)
        .applyQuaternion(new THREE.Quaternion().fromArray(quaternion)).add(new THREE.Vector3(x, y, z));
      const body = physics.addBody({ type: 'box', size: chassisSizeM }, 0,
        { position: position.toArray(), quaternion },
        { group: COLLISION.vehicle, userData: { vehicleId: id, surface: 'police-car' } });
      policeBodies.set(id, body);
    }
  }

  if (test) test.life = {
    wanted(stars, origin = vehicles.target) {
      removePolice();
      wanted.clear();
      const { x, y, z } = origin;
      const reports = [[], ['gunshot'], ...[1, 2, 3, 4].map(count => Array(count).fill('policeAssault'))][stars];
      const suspect = suspectVehicle();
      reports.forEach((type, i) => wanted.crime(type, { x, y, z },
        [{ id: `scenario-witness-${i}`, delay: 0, official: true }], time, suspect));
      wanted.tick(time, { position: vehicles.target, ...suspect });
      return wanted.stats();
    },
    // `along`: where on the nearest lane the car starts, as a fraction of its length.
    traffic(point, role, { speed = role === 'police' ? 5 : 2, paint, passenger, rear, patrol = false, modelId, along = 0.53 } = {}) {
      const lane = traffic.nearestLane(point);
      const car = traffic.spawn(lane.id, lane.length * along, { role, speed });
      if (paint !== undefined) car.paint = paint;
      if (passenger !== undefined) car.passenger = passenger;
      if (rear !== undefined) car.rear = rear;
      if (modelId !== undefined) car.modelId = modelId;
      release(car);
      vehicles.attachTraffic(car, 'low', trafficPaint(car));
      car.physics = 'low';
      traffic.collision(car.id, Infinity);
      if (role === 'police') {
        if (patrol) testPatrols.add(car.id);
        else units.set(car.id, { actor: car, onFoot: false, deployed: false, dispatchedAt: time });
      }
      return car.id;
    },
    crosswalk() {
      const signals = [...traffic.network.intersections.values()].filter(item => item.mode === 'signal' &&
        !traffic.phase(item.id).pedestrian);
      // An actuated signal cannot be read ahead: take one that is green now; the waiting pedestrian calls the pedestrian interval.
      if (traffic.actuated) return (signals.find(item => traffic.phase(item.id).green) ?? signals[0])?.id;
      // Start on a vehicle green with time to observe the pedestrian waiting.
      for (let delay = 3; delay <= 40; delay++) {
        const signal = signals.find(item => traffic.phase(item.id).green &&
          !signalPhase(time + delay - 1, signalOffset(item, traffic.planOf(item)), traffic.planOf(item)).pedestrian &&
          signalPhase(time + delay, signalOffset(item, traffic.planOf(item)), traffic.planOf(item)).pedestrian);
        if (signal) return signal.id;
      }
      return signals[0]?.id;
    },
    crossingTraffic(id) {
      return [...traffic.cars].filter(car => traffic.network.byId.get(car.edge).intersection === id).map(car => car.id);
    },
    remove(id) { testPatrols.delete(id); traffic.remove(id, 'scenario'); },
    /** Removes the ambient traffic cars within `radius` metres of (x, z) (photographs that need an empty road), but none in `keep`; the ids. */
    removeNear(x, z, radius, keep = []) {
      const ids = [...traffic.cars].filter(car => !keep.includes(car.id) && Math.hypot(car.pose.x - x, car.pose.z - z) < radius).map(car => car.id);
      for (const id of ids) traffic.remove(id, 'scenario');
      return ids;
    },
    /**
     * Closes the road through `box` ([minX, minZ, maxX, maxZ]) as a road closure does: every lane and junction connector with a
     * stretch inside it is closed (no car spawns on one, routes over it or turns into it; cars already routed through it re-route),
     * and the cars on those edges or inside the box are removed, but none in `keep`. `reopen` takes the returned `closed` back.
     */
    closeArea(box, keep = []) {
      const [x0, z0, x1, z1] = box;
      // Liang-Barsky: does the segment a-b meet the box?
      const meets = ({ a, b }) => {
        let t0 = 0, t1 = 1;
        const dx = b.x - a.x, dz = b.z - a.z;
        for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dz, a.z - z0], [dz, z1 - a.z]]) {
          if (p === 0) { if (q < 0) return false; continue; }
          const r = q / p;
          if (p < 0) { if (r > t1) return false; t0 = Math.max(t0, r); } else { if (r < t0) return false; t1 = Math.min(t1, r); }
        }
        return true;
      };
      const closed = [...traffic.network.byId.values()].filter(edge => edge.segments.some(meets))
        .map(edge => edge.id).filter(id => traffic.network.setClosed(id));
      const shut = new Set(closed);
      const inside = ({ x, z }) => x >= x0 && x <= x1 && z >= z0 && z <= z1;
      const removed = [...traffic.cars].filter(car => !keep.includes(car.id) && (shut.has(car.edge) || inside(car.pose))).map(car => car.id);
      for (const id of removed) traffic.remove(id, 'scenario');
      return { closed, removed };
    },
    reopen(ids = []) { for (const id of ids) traffic.network.setClosed(id, false); },
    // Force and inspect ambient incidents. `near` is [x, z], [x, y, z] or { x, z }.
    crime: {
      trigger(type, { seed, near, variant } = {}) {
        const at = Array.isArray(near) ? { x: near[0], z: near.at(-1) } : near;
        return crimes.trigger(type, { seed, near: at, variant });
      },
      incidents: () => crimes.incidents(),
      setRate: value => crimes.setRate(value),
      stats: () => crimes.stats(),
      maneuvers: () => crimeWorld.maneuverReport(),
      refillReport: () => crimeWorld.refillReport(),
      // Test hook: the observer (traffic bodies, culling) follows a traffic car instead of the player, so a pursuit that drives
      // away stays within physics range the way it does when the player watches it.
      observe(id) { observedCar = id; },
      // Test hooks for the physical PIT: `stagePit` puts a police car just inside PIT range behind a rolling civilian and
      // returns both ids (null while no car qualifies); `startPit` hands them to the stop controller, which
      // then drives the unit into the car's rear quarter exactly as it does for a pursuit.
      // The unit's slot (8 m back, 1 m to one side) and its run up that side of the suspect must be free: a traffic car already
      // following the suspect would sit inside the new body (a rail car's stand-in collider does not give way), and a kerb-parked
      // car on that side (static, so checked along the whole run-up the suspect covers in about three seconds) stops the unit
      // dead a car length after it starts. The unit takes the suspect's left when that side is free and its right otherwise.
      stagePit(minSpeed = 6) {
        const freeSide = (car, side) => {
          const { sin, cos } = Math, fx = sin(car.pose.yaw), fz = cos(car.pose.yaw), rx = cos(car.pose.yaw), rz = -sin(car.pose.yaw);
          const blocks = (x, z, ahead) => {
            const dx = x - car.pose.x, dz = z - car.pose.z;
            const along = dx * fx + dz * fz, across = (dx * rx + dz * rz) * side;
            return along > -14 && along < ahead && across > -1.6 && across < 4.2;
          };
          for (const other of traffic.cars) if (other !== car && blocks(other.pose.x, other.pose.z, 3)) return false;
          const reach = 3 + car.speed * 3;
          for (const parked of vehicles.obstacles) if (blocks(parked.position[0], parked.position[2], reach)) return false;
          return true;
        };
        for (const car of traffic.cars) {
          if (car.role !== 'civilian' || car.criminal || car.stationary || car.abandoning || !car.physics || car.speed < minSpeed || car.s < 12) continue;
          if (vehicleModel(trafficModel(car)).definition.dynamics.massKg >= HEAVY_KG) continue;
          const lane = traffic.network.byId.get(car.edge);
          if (lane?.kind !== 'lane' || lane.length - car.s < 14) continue;
          // side -1 is the suspect's left (a positive traffic `lateral`), +1 its right; the PIT controller keeps the side it starts on.
          const side = [-1, 1].find(candidate => freeSide(car, candidate));
          if (!side) continue;
          const unit = traffic.spawn(car.edge, car.s - 8, { role: 'police', speed: car.speed, lateral: -side });
          if (!unit) continue;
          traffic.setPriority(unit.id, true);
          traffic.setPriority(car.id, true);
          return { suspect: car.id, unit: unit.id, side: side < 0 ? 'left' : 'right' };
        }
        return null;
      },
      startPit: (suspectId, unitId) => crimeWorld.startManeuver('pit', suspectId, [unitId]),
      clearPit(suspectId, unitId) {
        crimeWorld.endManeuver(suspectId);
        traffic.setPriority(suspectId, false);
        traffic.remove(unitId);
        observedCar = null;
      },
      abandonAll: () => crimes.abandonAll(),
      // Test hooks: harm the suspect the way the game would. `hurtPerson` uses melee so the player's wanted state stays out of it.
      hurtPerson: id => { const at = crimeWorld.person(id)?.position; return Boolean(at && pedestrians.hit({ id, point: [at.x, (at.y ?? 0) + 1.1, at.z],
        direction: [0, 0, 1], region: 'chest' }, 999, 10, time, 'melee')); },
      destroyVehicle: id => { const state = vehicles.trafficState(id); return Boolean(state && vehicles.wreck(id, state.position)); },
    },
  };

  const emergency = createEmergencyDispatch({ scene, host, scheduler, traffic, vehicles, combat, physics, wanted });
  if (test) {
    test.emergency = emergency.snapshot;
    test.clearEmergency = emergency.clear;
  }
  return {
    get warmRoots() { return view.warmRoots; },
    activePhysics: () => active && traffic.physical,
    get time() { return time; },
    get wanted() { return wanted; },
    /** T1 transit: the traffic system buses are spawned into. */
    get traffic() { return traffic; },
    reportRobbery(type, point, victim) {
      const reports = [...officerReports(point), ...witnesses(point, victim?.id).map(witness => ({
        ...witness, generation: pedestrians.generation(witness.id),
      }))];
      if (victim) reports.push({ id: victim.id, generation: victim.generation, delay: 2.05 });
      if (type === 'storeRobbery') reports.unshift({ id: 'store-alarm', official: true, delay: 1.4 });
      wanted.crime(type, point, reports, time, suspectVehicle());
    },
    policeSee(point) { return officerReports(point).length > 0 ||
      Boolean(response.air?.sees(point, wanted.lastSeen)) ||
      [...units.values()].some(({ actor }) => dist(actor.pose, point) < 48 && lineOfSight(actor.pose, point)); },
    arrestDistance(point) {
      let nearest = Infinity;
      for (const officer of pedestrians.officers) {
        const distance = dist(officer.position, point);
        if (distance < nearest && lineOfSight(officer.position, point)) nearest = distance;
      }
      return nearest;
    },
    /** The nearest officer who sees `point` ({ id, position: [x, y, z] } or null): the one who makes the arrest. */
    arrestOfficer(point) {
      let best = null, nearest = Infinity;
      for (const officer of pedestrians.officers) {
        const distance = dist(officer.position, point);
        if (distance < nearest && lineOfSight(officer.position, point)) { nearest = distance; best = officer; }
      }
      return best && { id: best.id, position: [best.position.x, best.position.y, best.position.z] };
    },
    /** Hide an officer while an animated stand-in plays them (B1 police extraction); clearWanted() brings them back. */
    concealOfficer(id) { pedestrians.conceal?.(id, true); },
    clearWanted() { wanted.clear(); removePolice(); },
    spawnMissionRival(point) {
      const lane = traffic.nearestLane(point);
      if (!lane) return null;
      const { s } = projectArc(lane, point);
      const start = s > 18 ? s - 16 : Math.min(lane.length - 4, s + 16);
      const car = traffic.spawn(lane.id, start, { role: 'civilian', speed: 8 });
      if (!car) return null;
      traffic.setPursuit(car.id, { pace: 1.16 });
      traffic.setPriority(car.id, true);
      traffic.setIntercept(car.id, () => {
        const { x, z } = vehicles.target;
        return { x, z, speed: 14 };
      });
      return car.id;
    },
    missionRival: id => traffic.get(id)?.pose,
    removeMissionRival: id => traffic.remove(id, 'mission-ended'),
    spawnRaceDrivers(course) {
      const { grid, forward, gates } = course;
      const lanePoint = point => ({ x: point.x - forward.z * 3.5, z: point.z + forward.x * 3.5 });
      const lane = traffic.nearestLane(lanePoint(grid));
      const finish = traffic.nearestLane(lanePoint(gates.at(-1)));
      const aligned = edge => edge && (edge.b.x - edge.a.x) * forward.x + (edge.b.z - edge.a.z) * forward.z > 0;
      if (!aligned(lane) || !aligned(finish)) return [];
      const start = projectArc(lane, lanePoint(grid)).s;
      const drivers = [];
      for (const [offset, modelId, paint, pace] of [[0, 'vireo_coupe', .18, 1.24], [5.5, 'mote_hatch', .75, 1.15]]) {
        const distance = Math.max(0, start - offset);
        const at = sampleArc(lane, distance);
        if (scheduler.spatial.query(at.x, at.z, 3.2, car => car.kind === 'traffic' || car.kind === 'parked').length) continue;
        const car = traffic.spawn(lane.id, distance, { speed: 0, goal: finish.id, modelId, paint });
        if (!car) continue;
        car.passenger = false;
        traffic.setPriority(car.id, true);
        traffic.setPursuit(car.id, { pace });
        traffic.halt(car.id, 10);
        raceDrivers.add(car.id);
        drivers.push(car.id);
      }
      scheduler.invalidate('traffic');
      return drivers;
    },
    startRaceDrivers(drivers) { for (const id of drivers) traffic.halt(id, 0); },
    raceDriver: id => traffic.get(id)?.pose,
    removeRaceDrivers(drivers) {
      for (const id of drivers) {
        raceDrivers.delete(id);
        traffic.remove(id, 'race-ended');
      }
    },
    get active() { return active; },
    get visualActivity() { return visibleTrafficMotion || visibleResponse || response.moving; },
    get idleHz() { return active ? TRAFFIC_QUALITY[quality].hz[0] : 0; },
    setQuality(tier) { quality = tier; nextGraphics = -Infinity; response.setQuality(tier); traffic.setQuality(tier); crimes.setQuality(tier); emergency.setQuality(tier); },
    get crime() { return crimes; },
    serviceBayClear(point) {
      return !scheduler.spatial.query(point.x, point.z, 7, item => item.kind === 'traffic').length;
    },
    navigation: { network: traffic.network, nearestLane: point => traffic.nearestLane(point),
      project: projectArc, sample: sampleArc },
    mapPolice() {
      const positions = [];
      for (const car of traffic.cars) {
        if (car.role === 'police') positions.push(car.pose);
        if (car.role === 'roadblock') positions.push({ ...car.pose, kind: 'roadblock' });
      }
      positions.push(...response.blips());
      for (const officer of pedestrians.officers) positions.push(officer.position);
      return positions;
    },
    observerOverride() {
      const car = observedCar && traffic.get(observedCar);
      return car ? { x: car.pose.x, y: car.pose.y ?? 0, z: car.pose.z } : null;
    },
    phase(id) { return traffic.phase(id); },
    /** SIG-1: the signal controllers' state as JSON (null for fixed-time signals), and its restore. Ambient cars are not saved, so a load restarts them at rest. */
    signalState() { return traffic.signalState(); },
    restoreSignals(saved) { traffic.restoreSignals(saved); },
    /** V2 social: a civilian car's driver reacts (the traffic system's own react(): 'flee' drives off). */
    reactTraffic(id, reaction, seconds) { return traffic.react(id, reaction, seconds); },
    canCross(id, jaywalk = false) {
      const phase = traffic.phase(id);
      if (!jaywalk && phase && !phase.pedestrian) {
        traffic.callPedestrian(id);
        return false;
      }
      for (const car of traffic.cars) {
        if (traffic.network.byId.get(car.edge).intersection === id ||
            (jaywalk && traffic.network.byId.get(car.committed)?.intersection === id)) return false;
      }
      return true;
    },
    tick(now, { running, enabled: ambient, observer, lodDirty, density, rain, legacyRender, inView }) {
      time = now;
      emergency.syncTime(now, ambient);
      watched = observer;
      enabled = ambient;
      active = (enabled || raceDrivers.size > 0) && running;
      const wasActive = lastWasActive;
      if (wasActive !== active) nextGraphics = -Infinity;
      if (wasActive && !active) traffic.suspend();
      const moved = dist(observer, previousObserver) > 0.4;
      if (active || moved || lodDirty || vehicles.active || wasActive) syncObstacles(observer);
      if (lodDirty || moved) scheduler.invalidate('parked-cars');
      const context = { active, ambient: enabled, observer, density, lodDirty: lodDirty || moved,
        population: pedestrians.prepare(now, observer, running, density, rain) };
      scheduler.tick(now, context);
      if (active && now >= nextSoundTraffic) {
        nextSoundTraffic = now + .16;
        for (const car of traffic.cars) {
          if (dist(car.pose, observer) < 34 && !car.stationary) {
            host.emit('traffic:audio', { id: car.id, pose: car.pose, speed: car.speed, modelId: trafficModel(car) });
          }
        }
      }
      if (wanted.active || policeBodies.size) syncPoliceBodies(observer);
      response.tick();
      if (context.didLOD) previousObserver = { x: observer.x, z: observer.z };
      lastWasActive = active;
      // Traffic does not step with ambient life off (debug), but a physical traffic car can still move under the vehicle
      // core (one that shook off a carjacker, B11): redraw while vehicles are active, or it freezes on screen
      if (moved || !active && traffic.physical && vehicles.active) nextGraphics = -Infinity;
      if (legacyRender) return context.didLOD || active && (now >= nextGraphics || vehicles.active) || wasActive !== active;
      const hadTraffic = visibleTraffic;
      visibleTraffic = visibleTrafficMotion = visibleResponse = false;
      if (active) {
        const { draw } = TRAFFIC_QUALITY[quality];
        for (const car of traffic.cars) {
          if (dist(car.pose, observer) >= draw || !inView(car.pose, 4) || city.isLoaded?.(car.pose) === false) continue;
          visibleTraffic = true;
          if (Math.abs(car.speed) > 0.05 || car.response?.siren || car.role === 'police' || car.role === 'roadblock') {
            visibleTrafficMotion = true;
            break;
          }
        }
        visibleResponse = emergency.visibleActivity(observer, Math.max(draw, 56), inView);
      }
      const signalChanged = active && !visibleTrafficMotion && view.signalsChanged(traffic, inView);
      if (hadTraffic !== visibleTraffic || signalChanged) nextGraphics = -Infinity;
      return context.didLOD || hadTraffic !== visibleTraffic || wasActive !== active || signalChanged;
    },
    render(observer, lampsOn = false, collectBeam, legacyRender) {
      response.render(time);
      emergency.render(time, active, legacyRender);
      if (!visibleTrafficMotion && time < nextGraphics) return;
      const start = performance.now();
      rendered = view.render(traffic, observer, quality, time, TRAFFIC_QUALITY[quality].draw, lampsOn, collectBeam,
        !legacyRender && active);
      visualCalls++;
      visualMs += performance.now() - start;
      nextGraphics = active ? time + 1 / TRAFFIC_QUALITY[quality].hz[0] - 0.002 : Infinity;
    },
    trace(from, to) {
      let best = null;
      for (const car of traffic.cars) {
        if (car.physics || vehicles.trafficState(car.id)) continue;
        const { x, y = 0, z, yaw } = car.pose;
        best = nearestHit(best, traceVehicle(from, to, { id: car.id, modelId: trafficModel(car), position: [x, y, z],
          quaternion: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] }));
      }
      return best;
    },
    damage(hit, amount, options) {
      const car = traffic.get(hit.id);
      if (!car || !vehicles.attachTraffic(car, 'low', trafficPaint(car))) return false;
      car.physics = 'low';
      traffic.collision(car.id, time + 2.2);
      return vehicles.damage(car.id, hit, amount, options);
    },
    *telemetryAgents() {
      const activeIds = new Set();
      for (const car of traffic.cars) {
        activeIds.add(car.id);
        const physical = car.physics && vehicles.trafficState(car.id);
        const rotation = physical?.quaternion ?? [car.pose.yaw];
        const unit = units.get(car.id);
        const state = car.stationary ? 'parked' : car.abandoning ? 'abandoning' :
          car.telemetryMotion ?? 'routing';
        yield { id: car.id, kind: car.role === 'police' || car.role === 'roadblock' ? 'police' : 'car',
          state: unit ? `${unit.deployed ? 'arrived' : 'dispatched'}:${state}` : state,
          pos: physical?.position ?? asArray(car.pose), speed: physical?.speed ?? car.speed, rotation,
          extra: car.telemetryTraffic,
          vehicle: true, moving: !car.stationary && !car.abandoning && state === 'moving',
          flipped: Boolean(physical && 1 - 2 * (rotation[0] ** 2 + rotation[2] ** 2) < 0.5) };
      }
      for (const car of vehicles.obstacles) {
        if (activeIds.has(car.id)) continue;
        const { id, position: pos, quaternion: rotation, speed } = car;
        yield { id, kind: 'car', state: 'parked', pos, rotation, speed, vehicle: true,
          flipped: 1 - 2 * (rotation[0] ** 2 + rotation[2] ** 2) < 0.5 };
      }
      yield* pedestrians.telemetryAgents();
    },
    debug() {
      return { time, running: active, visualMs, visualCalls, proxies: trafficProxies.count, proxyDiag: { ...trafficProxies.diag }, running: active, observer: [watched.x, watched.z], ...rendered, ...traffic.stats(),
        cars: [...traffic.cars].map(car => ({ id: car.id, role: car.role, modelId: trafficModel(car), edge: car.edge, position: asArray(car.pose),
          yaw: car.pose.yaw, speed: car.speed, physics: car.physics, proxy: Boolean(car.proxy), proxyBody: trafficProxies.has(car.id), passenger: car.passenger, s: car.s, stationary: Boolean(car.stationary),
          occupants: view.occupancy.get(car.id) ?? null })),
        wanted: { ...wanted.stats(), units: units.size, roadblocks: roadblocks.size, arrived, officers: pedestrians.officers.length,
          ...response.stats() },
        crime: crimes.stats() };
    },
    /**
     * Test probe (P1): every ambient car's lane, and for a car on a signal intersection's connector, the phase now and how long
     * ago its own movement last had green, so a smoke can tell a car that crossed on red from one that committed on green.
     */
    trafficProbe() {
      const out = [];
      for (const car of traffic.cars) {
        const edge = traffic.network.byId.get(car.edge);
        const intersection = edge?.intersection ? traffic.network.intersections.get(edge.intersection) : null;
        let sinceGreen = null, green = null;
        if (intersection?.mode === 'signal') {
          green = traffic.phase(intersection.id).green;
          sinceGreen = traffic.sinceGreen(intersection.id, edge.group);
        }
        out.push({ id: car.id, edge: car.edge, kind: edge?.kind ?? null, intersection: intersection?.id ?? null, signal: intersection?.mode === 'signal',
          group: edge?.group ?? null, green, sinceGreen, speed: +car.speed.toFixed(2), physics: car.physics ?? null,
          reckless: Boolean(car.criminal?.reckless || car.pursuit?.reckless), x: +car.pose.x.toFixed(1), z: +car.pose.z.toFixed(1),
          committed: car.committed ?? null, toEnd: edge ? +(edge.length - car.s).toFixed(2) : null, time: +time.toFixed(2),
          // SIG-1 debug: why a car is standing still: a hold timer, a body, a gate it waits at, and what stands within 14 m of it
          ...(car.speed < 0.5 ? { held: +Math.max(0, (car.heldUntil ?? 0) - time).toFixed(1), waited: car.waited ?? null, gate: car.gate ?? null, role: car.role ?? null,
            stationary: Boolean(car.stationary), blockers: scheduler.spatial.query(car.pose.x, car.pose.z, 14, item => item !== car).slice(0, 4)
              .map(item => `${item.kind ?? '?'}${item.obstacle ? '!' : ''}@${Math.round(Math.hypot((item.pose?.x ?? item.x ?? 0) - car.pose.x, (item.pose?.z ?? item.z ?? 0) - car.pose.z))}`) } : {}) });
      }
      return out;
    },
    /** Debug: the nearest junction within `radius` metres of a point, with its mode and (when signalled) its phase. */
    signalProbe(x, z, radius = 45) {
      let best = null;
      for (const item of traffic.network.intersections.values()) {
        const distance = Math.hypot(item.x - x, item.z - z);
        if (distance < radius && (!best || distance < best.distance)) best = { item, distance };
      }
      if (!best) return null;
      const out = { id: best.item.id, mode: best.item.mode, distance: Math.round(best.distance) };
      if (best.item.mode === 'signal') Object.assign(out, traffic.phase(best.item.id));
      return out;
    },
    spawnStopped(laneId) {
      const lane = traffic.network.byId.get(laneId);
      if (!lane) return null;
      const turn = lane.next.map(id => traffic.network.byId.get(id))
        .find(edge => traffic.phase(edge.intersection)?.green !== edge.group);
      if (!turn) return null;
      const car = traffic.spawn(laneId, lane.length - 4.1, { speed: 0, goal: turn.outgoing });
      if (!car) return null;
      const { x, z, yaw } = car.pose;
      const { driver } = vehicleModel(trafficModel(car));
      const out = new THREE.Vector3().fromArray(driver.exit).sub(new THREE.Vector3().fromArray(driver.entry));
      const position = new THREE.Vector3().fromArray(driver.entry).addScaledVector(out, 1.5)
        .applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw).add(new THREE.Vector3(x, 0, z));
      return { id: car.id, position: position.toArray(), yaw: yaw + Math.atan2(-out.x, -out.z) };
    },
    dispose() {
      for (const off of offs) off();
      emergency.dispose();
      crimes.dispose();
      crimeWorld.cleanup();
      response.clear();
      for (const body of policeBodies.values()) physics.remove(body);
      policeBodies.clear();
      traffic.dispose();
      trafficProxies.dispose();
      view.dispose();
    },
  };
}
