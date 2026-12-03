import * as THREE from 'three';
import { ccCharacters } from '../../vendor/extensions/character-cc/index.js';
import { worldToPose } from '../../vendor/extensions/character-cc/vendor/cc/animation/canonical.js';
import { PLAYER_AVATAR } from '../avatar-config.js';
import { trafficModel, trafficPaint, vehicleModel } from '../vehicles/catalog.js';
import { visualLOD } from '../vehicles/parking.js';

const LAMP = { red: new THREE.Color('#f34438'), green: new THREE.Color('#40ef75'), left: new THREE.Color('#c6e949') };
const SKIN = ['#b68869', '#9b694e', '#c39378', '#80604e'];
const CLOTH = ['#586974', '#493e3a', '#707657', '#273547'];
const BODY_LIMIT = { HIGH: 4, MEDIUM: 3, LOW: 2, MINIMAL: 1 };
const roadStates = new Map();
const PROXY_CAPACITY = 80;
const POSE_DISTANCE = { HIGH: 28, MEDIUM: 22, LOW: 16, MINIMAL: 12 };
const mask = new THREE.Object3D();
const dummy = new THREE.Object3D();
const signalDirections = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function poseDriver(character) {
  const heads = character.restHeads();
  const world = {};
  const rest = new THREE.Vector3(), bone = new THREE.Vector3(), direction = new THREE.Vector3(), rotation = new THREE.Quaternion();
  for (const [side, sign] of [['left', 1], ['right', -1]]) {
    for (const [joint, end, vector] of [
      ['UpperLeg', 'LowerLeg', [sign * 0.1, 0.14, 1]],
      ['LowerLeg', 'Foot', [0, -0.61, 0.79]],
      ['UpperArm', 'LowerArm', [sign * 0.16, -0.82, 0.59]],
      ['LowerArm', 'Hand', [-sign * 0.34, 0.19, 1]],
    ]) {
      const id = side + joint;
      rest.fromArray(heads[side + end]).sub(bone.fromArray(heads[id])).normalize();
      direction.fromArray(vector).normalize();
      world[id] = rotation.setFromUnitVectors(rest, direction).toArray();
    }
  }
  character.applyPose({ joints: worldToPose(world) });
  return new THREE.Vector3(0, -heads.hips[1] - 0.12, 0);
}

function railState(definition, angle, lampsOn, braking) {
  if (!roadStates.has(definition)) {
    roadStates.set(definition, { parts: Object.fromEntries(Object.keys(definition.parts).map(part => [part, { fraction: 0 }])),
      controls: { steer: 0, brake: 0, gear: 1 }, lights: true, electrics: true, indicators: 'off', indicatorPhase: 0 });
  }
  const base = roadStates.get(definition);
  return { ...base, lights: lampsOn, controls: { ...base.controls, brake: Number(braking) }, wheelAngle: angle };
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
  const result = await Promise.allSettled(Array.from({ length: 4 }, (_, i) => provider.create({
    kind: 'npc', signal, options: { ...PLAYER_AVATAR, hair: null, skin: SKIN[i],
      colors: { ...PLAYER_AVATAR.colors, jacket: { primary: CLOTH[i], secondary: '#353b39' } } },
  })));
  const failure = result.find(item => item.status === 'rejected');
  if (failure || signal.aborted) {
    for (const item of result) if (item.status === 'fulfilled') item.value.dispose();
    throw failure?.reason ?? signal.reason;
  }
  const drivers = result.map(({ value: character }) => {
    character.root.visible = false;
    return { character, offset: poseDriver(character) };
  });
  const palette = SKIN.map(value => new THREE.Color(value));
  const fabric = CLOTH.map(value => new THREE.Color(value));
  const props = new Map();
  const hardware = new THREE.MeshStandardMaterial({ color: '#303c3f', roughness: 0.79 });
  const bulbs = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  const people = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.87 });
  const capacity = city.laneGraph.intersections.length * 4;
  const poles = instance(scene, 'Traffic signal poles', new THREE.BoxGeometry(0.115, 3.1, 0.115), hardware, capacity);
  const heads = instance(scene, 'Traffic signal housings', new THREE.BoxGeometry(0.28, 0.49, 0.15), hardware, capacity);
  const lamps = instance(scene, 'Traffic signal faces', new THREE.BoxGeometry(0.17, 0.17, 0.04), bulbs, capacity);
  const beacons = instance(scene, 'Police light bars', new THREE.BoxGeometry(0.41, 0.1, 0.2), bulbs, 40);
  const red = new THREE.Color('#fa343d'), blue = new THREE.Color('#3b72ff');
  const proxyHeads = instance(scene, 'Distant driver heads', new THREE.BoxGeometry(0.18, 0.23, 0.19), people, PROXY_CAPACITY);
  const proxyBodies = instance(scene, 'Distant driver bodies', new THREE.BoxGeometry(0.33, 0.4, 0.22), people, PROXY_CAPACITY);
  // A dark cap of hair, so a head reads against the pale seats and window glass.
  const proxyHair = instance(scene, 'Distant driver hair', new THREE.BoxGeometry(0.2, 0.09, 0.21), new THREE.MeshStandardMaterial({ color: '#241c18', roughness: 0.9 }), PROXY_CAPACITY);
  const cachedSignals = { x: Infinity, z: Infinity, phase: '', budget: 0 };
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
    occupancy.delete(id);
  }

  function drawSignals(traffic, observer, distance) {
    const centerX = Math.floor(observer.x / 6), centerZ = Math.floor(observer.z / 6);
    const key = [...traffic.network.intersections.values()].filter(item => item.mode === 'signal')
      .map(item => traffic.phase(item.id).green || '-').join(',');
    if (cachedSignals.x === centerX && cachedSignals.z === centerZ && cachedSignals.phase === key && cachedSignals.budget === distance) return;
    Object.assign(cachedSignals, { x: centerX, z: centerZ, phase: key, budget: distance });
    let count = 0;
    const control = city.grid.roadWidth / 2 + 0.6;
    for (const item of traffic.network.intersections.values()) {
      if (item.mode !== 'signal' || Math.hypot(item.x - observer.x, item.z - observer.z) > distance + 8) continue;
      const phase = traffic.phase(item.id);
      for (const [dx, dz] of signalDirections) {
        const x = item.x - dx * control - dz * control;
        const z = item.z - dz * control + dx * control;
        const yaw = Math.atan2(-dx, -dz);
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

  return {
    get warmRoots() { return drivers.map(({ character }) => character.root); },
    occupancy,
    render(traffic, observer, quality, time, draw, lampsOn, collectBeam) {
      display.length = 0;
      for (const car of traffic.cars) {
        const distance = Math.hypot(car.pose.x - observer.x, car.pose.z - observer.z);
        if (distance >= draw) {
          retire(car.id);
          continue;
        }
        display.push({ car, distance });
      }
      display.sort((a, b) => a.distance - b.distance);
      for (const id of props.keys()) if (!traffic.get(id)) retire(id);
      let detailed = 0, proxies = 0, lights = 0;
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
        const { x, y = 0, z, yaw } = car.pose;
        const state = physical ?? { position: [x, y, z], quaternion: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
          destroyed: false, steerRad: 0, wheels: [] };
        const wheelAngle = car.speed * time / definition.dynamics.radiusM % (2 * Math.PI);
        model.update(state, physical ? vehicles.trafficCore(car.id) : railState(definition, wheelAngle, lampsOn, car.braking && !car.stationary));
        collectBeam?.(model.root, observer);
        if (!model.root) { record(car.id, 0, 0, null); continue; }
        const seats = car.stationary ? [] : car.passenger ? [driver, passenger] : [driver];
        let shown = 0, posed = 0;
        for (const seat of seats) {
          mask.position.fromArray(seat.position).applyQuaternion(model.root.quaternion).add(model.root.position);
          const shade = Math.min(3, Math.floor(car.paint * 4));
          if (distance < POSE_DISTANCE[quality] && detailed < BODY_LIMIT[quality]) {
            const { character, offset } = drivers[detailed++];
            scene.add(character.root);
            character.root.position.copy(offset).applyQuaternion(model.root.quaternion).add(mask.position);
            character.root.quaternion.copy(model.root.quaternion);
            character.root.visible = true;
            shown++;
            posed++;
          } else if (proxies < PROXY_CAPACITY) {
            place(proxyHeads, proxies, mask.position.x, mask.position.y + 0.51, mask.position.z, yaw, palette[shade]);
            place(proxyHair, proxies, mask.position.x, mask.position.y + 0.65, mask.position.z, yaw);
            place(proxyBodies, proxies++, mask.position.x, mask.position.y + 0.27, mask.position.z, yaw, fabric[shade]);
            shown++;
          }
        }
        record(car.id, shown, posed, model.lod);
        if (car.role !== 'civilian') {
          const swap = Math.floor(time * 4) % 2;
          for (const side of [-1, 1]) {
            mask.position.set(side * 0.23, roofHeight, 0).applyQuaternion(model.root.quaternion).add(model.root.position);
            place(beacons, lights++, mask.position.x, mask.position.y, mask.position.z, yaw, (side > 0) === Boolean(swap) ? blue : red);
          }
        }
      }
      for (let i = detailed; i < drivers.length; i++) drivers[i].character.root.visible = false;
      finish(beacons, lights, true);
      finish(proxyHeads, proxies, true);
      finish(proxyHair, proxies);
      finish(proxyBodies, proxies, true);
      drawSignals(traffic, observer, draw);
      return { drawn: display.length, drivers: detailed, proxies, signals: lamps.count, policeLights: lights };
    },
    dispose() {
      for (const model of props.values()) model.dispose();
      for (const { character } of drivers) { character.root.removeFromParent(); character.dispose(); }
      for (const mesh of [poles, heads, lamps, beacons, proxyHeads, proxyBodies, proxyHair]) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
        mesh.dispose();
      }
      proxyHair.material.dispose();
      hardware.dispose();
      bulbs.dispose();
      people.dispose();
    },
  };
}
