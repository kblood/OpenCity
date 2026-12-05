import * as THREE from 'three';
import { ccCharacters } from '../../vendor/extensions/character-cc/index.js';
import { poseSeated } from '../vehicles/seated-pose.js';
import { DRIVER_CAST, adoptLook, castOptions, driverLook, lookSeed } from '../people/appearance.js';
import { disposeRig, dressRig, loadHats, prepareRig, showHat } from '../people/dress.js';
import { forgetOccupants, noteOccupant, occupantRole } from '../people/occupants.js';
import { trafficModel, trafficPaint, trafficRear, vehicleModel } from '../vehicles/catalog.js';
import { visualLOD } from '../vehicles/parking.js';
import { serviceRole } from '../emergency/config.js';
import { signalPoles } from '../props/layout.js';

const LAMP = { red: new THREE.Color('#f34438'), green: new THREE.Color('#40ef75'), left: new THREE.Color('#c6e949') };
const BODY_LIMIT = { HIGH: 4, MEDIUM: 3, LOW: 2, MINIMAL: 1 };
const roadStates = new Map();
const PROXY_CAPACITY = 80;
const POSE_DISTANCE = { HIGH: 28, MEDIUM: 22, LOW: 16, MINIMAL: 12 };
const mask = new THREE.Object3D();
const dummy = new THREE.Object3D();
const lerp = THREE.MathUtils.lerp;

function renderPose(car, samples, time) {
  const pose = car.pose;
  let sample = samples.get(car.id);
  if (!sample) {
    sample = { at: car.last, from: { ...pose }, to: { ...pose }, pose: {} };
    samples.set(car.id, sample);
  }
  if (sample.at !== car.last) {
    Object.assign(sample.from, sample.to);
    Object.assign(sample.to, pose);
    sample.at = car.last;
  }
  const t = THREE.MathUtils.clamp((time - sample.at) / Math.max(0.001, car.due - sample.at), 0, 1);
  const turn = sample.to.yaw - sample.from.yaw;
  return Object.assign(sample.pose, {
    x: lerp(sample.from.x, sample.to.x, t),
    y: lerp(sample.from.y ?? 0, sample.to.y ?? 0, t),
    z: lerp(sample.from.z, sample.to.z, t),
    yaw: sample.from.yaw + Math.atan2(Math.sin(turn), Math.cos(turn)) * t,
    pitch: lerp(sample.from.pitch ?? 0, sample.to.pitch ?? 0, t),
  });
}

function railState(definition, angle, lampsOn, braking, door) {
  if (!roadStates.has(definition)) {
    roadStates.set(definition, { parts: Object.fromEntries(Object.keys(definition.parts).map(part => [part, { fraction: 0 }])),
      controls: { steer: 0, brake: 0, gear: 1 }, lights: true, electrics: true, indicators: 'off', indicatorPhase: 0 });
  }
  const base = roadStates.get(definition);
  return { ...base, parts: door ? { ...base.parts, [door]: { fraction: 1 } } : base.parts,
    lights: lampsOn, controls: { ...base.controls, brake: Number(braking) }, wheelAngle: angle };
}

function instance(scene, name, geometry, material, capacity) {
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = name;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  scene.add(mesh);
  return mesh;
}

function finish(mesh, count, color = false) {
  mesh.count = count;
  if (count > 0) {
    mesh.instanceMatrix.needsUpdate = true;
    if (color && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }
}

function place(mesh, index, x, y, z, yaw, color) {
  dummy.position.set(x, y, z);
  dummy.rotation.y = yaw;
  dummy.updateMatrix();
  mesh.setMatrixAt(index, dummy.matrix);
  if (color) mesh.setColorAt(index, color);
}

export async function createLifeView({ scene, vehicles, city, assetsURL, signal }) {
  const provider = ccCharacters({ assetsURL, quality: 'low' });
  // C12: one rig per driver cast (both sexes, hair, bald); each seat recolours the rig it gets to its own look.
  const result = await Promise.allSettled([loadHats(), ...DRIVER_CAST.map((cast, i) => provider.create({
    kind: 'npc', signal, options: castOptions(cast, driverLook(`warm-${i}`, null, i)),
  }))]).then(([hats, ...rigs]) => (hats.status === 'rejected' ? [hats, ...rigs] : rigs));
  const failure = result.find(item => item.status === 'rejected');
  if (failure || signal.aborted) {
    for (const item of result) if (item.status === 'fulfilled') item.value.dispose();
    throw failure?.reason ?? signal.reason;
  }
  const drivers = result.map(({ value: character }, cast) => {
    const wardrobe = prepareRig(character, { hat: true });
    character.root.visible = false;
    return { character, cast, wardrobe, offset: poseSeated(character, true), key: null, used: false };
  });
  // Looks per car and seat, with the colours the distant proxies draw: { [seatId]: { look, role, key, skin, top, hair, casts } }.
  const occupantLooks = new Map();
  function seatLook(car, seat) {
    let seats = occupantLooks.get(car.id);
    if (!seats) occupantLooks.set(car.id, seats = new Map());
    const role = occupantRole(car);
    let entry = seats.get(seat.id);
    if (!entry || entry.role !== role) {
      const key = `${car.id}:${seat.id}`;
      const look = driverLook(key, role);
      entry = { look, role, key, skin: new THREE.Color(look.skin), top: new THREE.Color(look.silhouette.top),
        hair: new THREE.Color(look.hat?.color ?? (look.silhouette.hairStyle ? look.hairColor : look.skin)), casts: new Map() };
      seats.set(seat.id, entry);
    }
    return entry;
  }
  // The seat's person on a given driver rig: the seat's own look on its preferred rig, else the same person (skin, hair
  // colour, garment colours) adopted by the stand-in rig. Cached, so the rig is only recoloured when the person changes.
  function castLook(entry, cast) {
    if (entry.look.cast === cast) return entry.look;
    let look = entry.casts.get(cast);
    if (!look) entry.casts.set(cast, look = { cast, ...adoptLook(DRIVER_CAST[cast], entry.look, lookSeed(entry.key)) });
    return look;
  }
  function takeDriver(key, cast) {
    return drivers.find(item => !item.used && item.key === key) ?? drivers.find(item => !item.used && item.cast === cast) ??
      drivers.find(item => !item.used);
  }
  const props = new Map(), samples = new Map();
  const hardware = new THREE.MeshStandardMaterial({ color: '#303c3f', roughness: 0.79 });
  const bulbs = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  const people = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.87 });
  const capacity = city.laneGraph.intersections.length * 4;
  const poles = instance(scene, 'Traffic signal poles', new THREE.BoxGeometry(0.115, 3.1, 0.115), hardware, capacity);
  const heads = instance(scene, 'Traffic signal housings', new THREE.BoxGeometry(0.28, 0.49, 0.15), hardware, capacity);
  const lamps = instance(scene, 'Traffic signal faces', new THREE.BoxGeometry(0.17, 0.17, 0.04), bulbs, capacity);
  // Its own material: the bars get per-instance colours only once a police car shows up, and a material shared between an
  // InstancedMesh with colours and one without makes three re-pick its shader program twice per frame.
  const beacons = instance(scene, 'Police light bars', new THREE.BoxGeometry(0.41, 0.1, 0.2), bulbs.clone(), 40);
  const red = new THREE.Color('#fa343d'), blue = new THREE.Color('#3b72ff');
  const proxyHeads = instance(scene, 'Distant driver heads', new THREE.BoxGeometry(0.18, 0.23, 0.19), people, PROXY_CAPACITY);
  const proxyBodies = instance(scene, 'Distant driver bodies', new THREE.BoxGeometry(0.33, 0.4, 0.22), people, PROXY_CAPACITY);
  // A dark cap of hair, so a head reads against the pale seats and window glass.
  const proxyHair = instance(scene, 'Distant driver hair', new THREE.BoxGeometry(0.2, 0.09, 0.21), new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9 }), PROXY_CAPACITY);
  // Instance colours from the start, so the programs never change when the first proxy is drawn (A7g).
  for (const mesh of [proxyHeads, proxyBodies, proxyHair]) mesh.setColorAt(0, new THREE.Color());
  const cachedSignals = { x: Infinity, z: Infinity, budget: 0, nearby: [], phases: new Map() };
  const polesAt = new Map();
  for (const pole of signalPoles(city)) {
    if (!polesAt.has(pole.intersection)) polesAt.set(pole.intersection, []);
    polesAt.get(pole.intersection).push(pole);
  }
  const display = [];
  // Seats drawn per car at the last render (a seated driver, a driver pose or a distant proxy each count one); the browser sweep
  // compares it with the seats the car should have.
  const occupancy = new Map();

  function record(id, shown, posed, lod) {
    const entry = occupancy.get(id);
    if (entry) Object.assign(entry, { shown, posed, lod });
    else occupancy.set(id, { shown, posed, lod });
  }

  function retire(id) {
    props.get(id)?.dispose();
    props.delete(id);
    samples.delete(id);
    occupancy.delete(id);
    occupantLooks.delete(id);
    forgetOccupants(id);
  }

  function drawSignals(traffic, observer, distance) {
    const centerX = Math.floor(observer.x / 6), centerZ = Math.floor(observer.z / 6);
    const newArea = cachedSignals.x !== centerX || cachedSignals.z !== centerZ || cachedSignals.budget !== distance;
    if (newArea) {
      const nearby = [...traffic.network.intersections.values()].filter(item =>
        item.mode === 'signal' && Math.hypot(item.x - observer.x, item.z - observer.z) <= distance + 8);
      Object.assign(cachedSignals, { x: centerX, z: centerZ, budget: distance, nearby });
    } else if (!signalsChanged(traffic)) return;
    cachedSignals.phases.clear();
    let count = 0;
    for (const item of cachedSignals.nearby) {
      const phase = traffic.phase(item.id);
      cachedSignals.phases.set(item.id, phase.green);
      // The layout owns where the poles stand, so the picture and the physics city's colliders agree (P1).
      for (const { x, z, dx, dz, yaw } of polesAt.get(item.id) ?? []) {
        const horizontal = dx ? 'x' : 'z';
        const color = phase.green === horizontal ? 'green' : phase.green === `${horizontal}:${dx + dz}` ? 'left' : 'red';
        place(poles, count, x, 1.65, z, yaw);
        place(heads, count, x, 3.06, z, yaw);
        place(lamps, count, x - dx * 0.096, color === 'red' ? 3.16 : 2.98, z - dz * 0.096, yaw, LAMP[color]);
        count++;
      }
    }
    finish(poles, count);
    finish(heads, count);
    finish(lamps, count, true);
  }

  function signalsChanged(traffic, inView) {
    return cachedSignals.nearby.some(item =>
      (!inView || inView(item, 7)) && cachedSignals.phases.get(item.id) !== traffic.phase(item.id).green);
  }

  return {
    get warmRoots() { return drivers.map(({ character }) => character.root); },
    signalsChanged,
    occupancy,
    render(traffic, observer, quality, time, draw, lampsOn, collectBeam, interpolate) {
      display.length = 0;
      for (const car of traffic.cars) {
        if (car.role === 'bus') continue; // T1 transit draws its own buses
        const distance = Math.hypot(car.pose.x - observer.x, car.pose.z - observer.z);
        if (distance >= draw || city.isLoaded?.(car.pose) === false) {
          retire(car.id);
          continue;
        }
        display.push({ car, distance });
      }
      display.sort((a, b) => a.distance - b.distance);
      for (const id of props.keys()) if (!traffic.get(id)) retire(id);
      let detailed = 0, proxies = 0, lights = 0;
      for (const item of drivers) item.used = false;
      for (const { car, distance } of display) {
        const modelId = trafficModel(car);
        const { definition, driver, passenger, roofHeight } = vehicleModel(modelId);
        let model = props.get(car.id);
        if (!model) {
          model = vehicles.makeAmbientModel(modelId, trafficPaint(car), car.id, quality);
          props.set(car.id, model);
        }
        model.setQuality(quality);
        model.setLOD(visualLOD(distance, quality, { currentLOD: model.lod, limit: draw }));
        const physical = vehicles.trafficState(car.id);
        if (physical) samples.delete(car.id);
        const { x, y = 0, z, yaw, pitch = 0 } = interpolate && !physical ? renderPose(car, samples, time) : car.pose;
        const sin = Math.sin(pitch / 2), cos = Math.cos(pitch / 2);
        const state = physical ?? { position: [x, y, z], quaternion: [
          sin * Math.cos(yaw / 2), cos * Math.sin(yaw / 2), -sin * Math.sin(yaw / 2), cos * Math.cos(yaw / 2)],
          destroyed: false, steerRad: 0, wheels: [] };
        const wheelAngle = car.speed * time / definition.dynamics.radiusM % (2 * Math.PI);
        model.update(state, physical ? vehicles.trafficCore(car.id) :
          railState(definition, wheelAngle, lampsOn, car.braking && !car.stationary, car.response?.door));
        if (serviceRole(car.role)) model.emergencyLights(Boolean(car.response?.siren), time);
        collectBeam?.(model.root, observer);
        if (!model.root) { record(car.id, 0, 0, null); continue; }
        const seats = car.stationary ? [] : car.passenger ? [driver, passenger] : [driver];
        const rear = !car.stationary && trafficRear(car);
        if (rear) seats.push(vehicleModel(modelId).seats.find(seat => seat.id === rear));
        model.replayOccupied = (car.stationary || car.response?.crewOut === driver.id ? 0 : 1) |
          (seats.length > 1 && car.response?.crewOut !== passenger.id ? 2 : 0);
        let shown = 0, posed = 0;
        for (const seat of seats) {
          if (seat.id === car.response?.crewOut || vehicles.seatHidden?.(car.id, seat.id)) continue;
          mask.position.fromArray(seat.position).applyQuaternion(model.root.quaternion).add(model.root.position);
          const preferred = seatLook(car, seat);
          if (distance < POSE_DISTANCE[quality] && detailed < BODY_LIMIT[quality]) {
            detailed++;
            const rig = takeDriver(preferred.key, preferred.look.cast);
            const { character, offset } = rig;
            rig.used = true;
            const shownLook = castLook(preferred, rig.cast);
            rig.key = preferred.key;
            dressRig(rig.wardrobe, shownLook);
            showHat(rig.wardrobe, true);
            // The carjack puppet (vehicles/index.js) wears the look the player saw in the seat.
            noteOccupant(car.id, seat.id, shownLook);
            scene.add(character.root);
            character.root.position.copy(offset).applyQuaternion(model.root.quaternion).add(mask.position);
            character.root.quaternion.copy(model.root.quaternion);
            character.root.visible = true;
            shown++;
            posed++;
          } else if (proxies < PROXY_CAPACITY) {
            place(proxyHeads, proxies, mask.position.x, mask.position.y + 0.51, mask.position.z, yaw, preferred.skin);
            place(proxyHair, proxies, mask.position.x, mask.position.y + 0.65, mask.position.z, yaw, preferred.hair);
            place(proxyBodies, proxies++, mask.position.x, mask.position.y + 0.27, mask.position.z, yaw, preferred.top);
            shown++;
          }
        }
        record(car.id, shown, posed, model.lod);
        if (car.role === 'police' || car.role === 'roadblock') {
          const swap = Math.floor(time * 4) % 2;
          for (const side of [-1, 1]) {
            mask.position.set(side * 0.23, roofHeight, 0).applyQuaternion(model.root.quaternion).add(model.root.position);
            place(beacons, lights++, mask.position.x, mask.position.y, mask.position.z, yaw, (side > 0) === Boolean(swap) ? blue : red);
          }
        }
      }
      for (const item of drivers) if (!item.used) item.character.root.visible = false;
      finish(beacons, lights, true);
      finish(proxyHeads, proxies, true);
      finish(proxyHair, proxies, true);
      finish(proxyBodies, proxies, true);
      drawSignals(traffic, observer, draw);
      return { drawn: display.length, drivers: detailed, proxies, signals: lamps.count, policeLights: lights };
    },
    dispose() {
      for (const model of props.values()) model.dispose();
      for (const { character, wardrobe } of drivers) { disposeRig(wardrobe); character.root.removeFromParent(); character.dispose(); }
      for (const mesh of [poles, heads, lamps, beacons, proxyHeads, proxyBodies, proxyHair]) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
        mesh.dispose();
      }
      proxyHair.material.dispose();
      hardware.dispose();
      bulbs.dispose();
      beacons.material.dispose();
      people.dispose();
    },
  };
}
