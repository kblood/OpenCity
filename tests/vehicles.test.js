import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { generateCity } from '../src/game/city/generate.js';
import { CAR_LOD, parkedCars, vehicleLOD } from '../src/game/vehicles/parking.js';
import { PARKING_WEIGHTS, vehicleModel } from '../src/game/vehicles/catalog.js';
import { createVehicleInteraction, drivingControls, updateTrafficRecovery } from '../src/game/vehicles/interaction.js';
import { createVehicleBatches } from '../src/game/vehicles/vehicle-batches.js';

test('every parking model occupies deterministic clear parking spots beside legal lanes', () => {
  for (const seed of [0, 1704, -12, 9331]) {
    const city = generateCity({ seed });
    const cars = parkedCars(city);
    assert.equal(cars.length, 10);
    assert.deepEqual(cars, parkedCars(city));
    assert.ok(new Set(cars.map(car => car.paint)).size > 1);
    assert.equal(new Set(cars.map(car => car.modelId)).size, PARKING_WEIGHTS.length);
    assert.equal(cars[0].modelId, 'aster_sedan');
    cars.forEach((car, index) => {
      const [x, y, z] = car.position;
      const sidewaysX = Math.abs(Math.cos(car.yaw));
      // Half extents of the body (without mirrors); the truck's long rear overhang sets its half length.
      const [width, , length] = vehicleModel(car.modelId).definition.dimensionsM;
      const halfWidth = Math.min(width, vehicleModel(car.modelId).definition.dynamics.chassisSizeM[0] + 0.3) / 2;
      const halfLength = Math.max(2.41, car.modelId === 'tolvan_box' ? 4.15 : length / 2);
      const halfX = sidewaysX > 0.5 ? halfWidth : halfLength;
      const halfZ = sidewaysX > 0.5 ? halfLength : halfWidth;
      assert.equal(y, 0);
      assert.ok(Math.abs(x) + halfX < city.cityEdge && Math.abs(z) + halfZ < city.cityEdge);
      assert.ok(city.spawns.vehicles.some(spawn => spawn.lane === car.lane));
      const across = sidewaysX > 0.5 ? x : z;
      assert.ok(city.coordinates.some(line => Math.abs(across - line) + halfWidth < city.grid.roadWidth / 2));
      for (const building of city.blocks.flatMap(block => block.buildings)) {
        assert.ok(Math.abs(x - building.x) >= halfX + building.width / 2 ||
          Math.abs(z - building.z) >= halfZ + building.depth / 2);
      }
      for (const previous of cars.slice(0, index)) {
        assert.ok(Math.hypot(x - previous.position[0], z - previous.position[2]) >= 30);
      }
    });
  }
});

test('vehicle tiers and mesh distance vary independently with hysteresis', () => {
  const at = (distance, extras) => vehicleLOD({ distance, quality: 'HIGH', currentTier: 'minimal', ...extras });
  const mesh = (distance, extras) => at(distance, extras).mesh;
  // The tier's own distances (full or balanced, game/lod-detail.js); a level holds 8 % past its boundary.
  const { full, lod1, lod2, view } = CAR_LOD.HIGH;
  assert.deepEqual(at(5), { tier: 'low', mesh: 0 });
  assert.equal(mesh(full - 1), 0);
  assert.equal(mesh(full + 1), 1);
  assert.equal(mesh(full * 1.05, { currentLOD: 0 }), 0);
  assert.equal(mesh(full * 0.95, { currentTier: 'low', currentLOD: 1 }), 1);
  assert.equal(at(31).tier, 'minimal');
  assert.equal(at(17, { currentTier: 'low', currentLOD: 1 }).tier, 'low');
  assert.equal(mesh(lod1 - 2), 1);
  assert.equal(mesh(lod1 + 2), 2);
  assert.equal(mesh(lod1 * 1.05, { currentLOD: 1 }), 1);
  assert.equal(mesh(lod2 - 1), 2);
  assert.equal(mesh(lod2 + 5), 'impostor');
  assert.equal(mesh(lod2 * 0.96, { currentLOD: 'impostor' }), 'impostor');
  assert.equal(mesh(lod2 * 0.9, { currentLOD: 'impostor' }), 2);
  assert.equal(mesh(view + 1, { currentLOD: 'impostor' }), 'impostor');
  assert.deepEqual(at(view + 7), { tier: 'minimal', mesh: null });
  assert.deepEqual(at(view + 7, { moving: true }), { tier: 'low', mesh: null });
  // A car with paint marks keeps its full mesh (the marks' atlas) out to the middle range, then goes to the far level; one
  // marked while on the middle mesh comes back to the full one.
  assert.equal(mesh(full + 1, { marked: true }), 0);
  assert.equal(mesh(lod1 - 1, { marked: true }), 0);
  assert.equal(mesh(lod1 * 1.05, { marked: true, currentLOD: 0 }), 0);
  assert.equal(mesh(lod1 + 2, { marked: true }), 2);
  assert.equal(mesh(full + 1, { marked: true, currentLOD: 1 }), 0);
  assert.equal(mesh(lod2 + 5, { marked: true }), 'impostor');
  assert.deepEqual(at(0, { occupied: true }), { tier: 'high', mesh: 0 });
  for (const quality of ['MEDIUM', 'LOW', 'MINIMAL']) {
    assert.deepEqual(at(0, { quality, occupied: true }), { tier: 'medium', mesh: 0 });
  }
  // Every tier keeps mesh LODs before the impostor, and the impostor reaches the draw distance.
  for (const quality of ['HIGH', 'MEDIUM', 'LOW', 'MINIMAL']) {
    const levels = [1, 10, 25, 40, 60, 80, 100, 130, 200, 260].map(distance => at(distance, { quality }).mesh);
    assert.deepEqual(levels.filter(level => level !== null), levels.slice(0, levels.filter(level => level !== null).length));
    assert.ok(levels.includes('impostor'), quality);
  }
});

test('pristine full-detail cars batch opaque parts and restore the shared originals before damage', () => {
  const scene = new THREE.Scene();
  const source = new THREE.Group();
  const wheel = new THREE.Group();
  wheel.name = 'Wheel_FL';
  source.add(wheel);
  const geometry = new THREE.BoxGeometry();
  geometry.clearGroups();
  const paint = new THREE.MeshStandardMaterial({ name: 'Paint' });
  const glass = new THREE.MeshStandardMaterial({ transparent: true });
  const lamp = new THREE.MeshStandardMaterial({ name: 'Lamp_Atlas' });
  const trim = new THREE.MeshStandardMaterial({ name: 'Black_Trim' });
  const housingGeometry = new THREE.BoxGeometry(1, 1, 1, 2, 1, 1);
  housingGeometry.clearGroups();
  const lampGroup = new THREE.Group();
  lampGroup.name = 'Lamp_Tail_L';
  source.add(lampGroup);
  for (const [name, parent, material] of [
    ['Body', source, paint], ['Door_Shell', source, paint], ['Glass_Door', source, glass], ['Glass_Mirror', source, glass],
    ['Lamp_Head_L', source, paint], ['Tire_FL', wheel, paint],
    ['Sign', source, lamp], ['Caster', source, paint], ['Receiver', source, paint], ['Housing', lampGroup, trim],
  ]) {
    const node = new THREE.Mesh(name === 'Housing' ? housingGeometry : geometry, material);
    node.name = name;
    node.castShadow = name === 'Caster';
    node.receiveShadow = name === 'Receiver';
    if (name === 'Glass_Mirror') {
      node.scale.x = -1;
      node.position.x = 3;
    }
    parent.add(node);
  }
  const batches = createVehicleBatches(scene, { sharedPivots: false, sharedLamps: false, multiDraw: false });
  const warmRoot = batches.warm(source, false, true);
  const warmed = [...warmRoot.children];
  const cars = [-1.5, 1.5].map(x => {
    const root = source.clone();
    root.position.set(x, 0, -6);
    scene.add(root);
    const setBatched = batches.bind(root, source, '#1144aa', false, true);
    setBatched(true);
    return { root, setBatched };
  });
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  const draw = () => {
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    scene.onBeforeRender(null, scene, camera, null);
    return scene.children.filter(object => object.isInstancedMesh && object.visible);
  };
  try {
    cars[0].root.getObjectByName('Wheel_FL').position.y = 0.25;
    const meshes = draw();
    assert.deepEqual(meshes, warmed, 'use the staged instance buffers in the live scene');
    assert.equal(warmRoot.children.length, 0);
    assert.deepEqual(meshes.map(mesh => mesh.count), [2, 2, 2]);
    // The dull trim inside a lamp assembly batches too; the lamp assembly's own meshes stay per car.
    assert.deepEqual(meshes.map(mesh => mesh.geometry.index.count / 3).sort((a, b) => a - b), [12, 20, 24]);
    const color = new THREE.Color();
    meshes[0].getColorAt(0, color);
    assert.equal(color.getHexString(), '1144aa');
    const wheelMesh = meshes.find(mesh => mesh.geometry.index.count === 36);
    const matrix = new THREE.Matrix4();
    wheelMesh.getMatrixAt(0, matrix);
    assert.equal(matrix.elements[13], 0.25);
    wheelMesh.getMatrixAt(1, matrix);
    assert.equal(matrix.elements[13], 0);
    const uploads = () => meshes.map(mesh => [mesh.instanceMatrix.version, mesh.instanceColor?.version]);
    const uploaded = uploads();
    draw();
    assert.deepEqual(uploads(), uploaded, 'stationary cars need no new matrix or paint uploads');
    cars[0].root.getObjectByName('Wheel_FL').position.y = 0.5;
    draw();
    assert.equal(wheelMesh.instanceMatrix.version, uploaded[meshes.indexOf(wheelMesh)][0] + 1);
    assert.deepEqual(uploads().map(([, paint]) => paint), uploaded.map(([, paint]) => paint));
    const { root, setBatched } = cars[0];
    // Frozen leaves drawn by a batch leave the scene graph while batched (no per-frame traversal); live ones stay, hidden.
    assert.equal(root.getObjectByName('Body'), undefined);
    for (const name of ['Lamp_Head_L', 'Sign', 'Caster', 'Receiver']) {
      assert.equal(root.getObjectByName(name).layers.mask, 1);
    }
    // Both panes (one mirrored) hide behind a single merged transparent mesh that keeps the shared material.
    for (const name of ['Glass_Door', 'Glass_Mirror']) assert.equal(root.getObjectByName(name), undefined);
    const panes = root.children.filter(node => node.name === 'Vehicle glass');
    assert.equal(panes.length, 1);
    assert.equal(panes[0].material, glass);
    assert.equal(panes[0].geometry.index.count / 3, 24);
    const position = panes[0].geometry.attributes.position, normal = panes[0].geometry.attributes.normal, index = panes[0].geometry.index;
    const [a, b, c, face] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (let i = 0; i < index.count; i += 3) {
      a.fromBufferAttribute(position, index.getX(i));
      b.fromBufferAttribute(position, index.getX(i + 1));
      c.fromBufferAttribute(position, index.getX(i + 2));
      face.subVectors(c, b).cross(a.clone().sub(b));
      const outward = new THREE.Vector3().fromBufferAttribute(normal, index.getX(i));
      assert.ok(face.dot(outward) > 0, 'baked mirrored triangles keep their outward winding');
    }
    setBatched(false);
    assert.equal(root.getObjectByName('Glass_Door').layers.mask, 1);
    assert.equal(root.children.filter(node => node.name === 'Vehicle glass').length, 0);
    assert.equal(root.getObjectByName('Body').layers.mask, 1);
    assert.equal(root.getObjectByName('Body').geometry, geometry);
    assert.deepEqual(draw().map(mesh => mesh.count), [1, 1, 1]);
    cars[1].root.position.x = 100;
    assert.deepEqual(draw(), []);
  } finally {
    batches.dispose();
    lamp.dispose();
    trim.dispose();
    housingGeometry.dispose();
    glass.dispose();
    paint.dispose();
    geometry.dispose();
  }
});

test('one material draw keeps each wheel pivot and each car lamp value independent', () => {
  const scene = new THREE.Scene();
  const source = new THREE.Group();
  const geometry = new THREE.BoxGeometry();
  geometry.clearGroups();
  const body = new THREE.MeshStandardMaterial({ name: 'Paint' });
  const lens = new THREE.MeshStandardMaterial({ emissive: 'red' });
  const node = (name, parent, material) => {
    const mesh = material ? new THREE.Mesh(geometry, material) : new THREE.Group();
    mesh.name = name;
    parent.add(mesh);
    return mesh;
  };
  node('Body', source, body);
  node('TireFL', node('Wheel_FL', source), body);
  node('TireFR', node('Wheel_FR', source), body);
  node('Lamp_Tail_L', source, lens);
  node('Lamp_Tail_R', source, lens);
  const batches = createVehicleBatches(scene, { sharedPivots: true, sharedLamps: true, multiDraw: false });
  try {
    const stage = batches.warm(source, false);
    const [paint, lamp] = stage.children;
    const shader = { uniforms: {}, vertexShader: '' };
    paint.material.onBeforeCompile(shader);
    const pivots = shader.uniforms.vehiclePivots.value;
    const cars = [-1.5, 1.5].map((x, i) => {
      const root = source.clone();
      root.position.set(x, 0, -6);
      root.getObjectByName('Wheel_FL').position.y = i + 0.25;
      root.getObjectByName('Wheel_FR').position.y = i + 0.5;
      const material = lens.clone();
      material.emissiveIntensity = i * 3;
      root.getObjectByName('Lamp_Tail_L').material = material;
      root.getObjectByName('Lamp_Tail_R').material = material;
      scene.add(root);
      const toggle = batches.bind(root, source, '#1144aa', false);
      toggle(true);
      return { root, toggle, material };
    });
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const draw = () => {
      scene.updateMatrixWorld();
      camera.updateMatrixWorld();
      scene.onBeforeRender(null, scene, camera);
      return scene.children.filter(object => object.isInstancedMesh && object.visible);
    };
    assert.deepEqual(draw(), [paint, lamp]);
    assert.deepEqual([paint.count, lamp.count], [2, 2]);
    assert.equal(paint.geometry.index.count, 3 * geometry.index.count);
    assert.equal(lamp.geometry.index.count, 2 * geometry.index.count);
    assert.deepEqual([13, 29, 45, 61].map(i => pivots.image.data[i]), [0.25, 0.5, 1.25, 1.5]);
    const emission = new THREE.Color();
    lamp.getColorAt(0, emission);
    assert.equal(emission.r, 0);
    lamp.getColorAt(1, emission);
    assert.equal(emission.r, 3);
    const version = pivots.version;
    draw();
    assert.equal(pivots.version, version);
    cars[0].material.emissiveIntensity = 3;
    cars[0].root.position.z = -9;
    const lampVersion = lamp.instanceColor.version;
    draw();
    assert.equal(lamp.instanceColor.version, lampVersion + 1);
    assert.equal(pivots.version, version);
    const lensPosition = cars[0].root.getObjectByName('Lamp_Tail_L').getWorldPosition(new THREE.Vector3());
    assert.equal(lensPosition.z, -9, 'vehicle light effects still see the moving lens in world space');
    cars[0].toggle(false);
    assert.equal(cars[0].root.getObjectByName('Lamp_Tail_L').layers.mask, 1);
    assert.equal(cars[0].root.getObjectByName('TireFL').layers.mask, 1);
    draw();
    assert.deepEqual([paint.count, lamp.count], [1, 1]);
    for (const { material } of cars) material.dispose();
  } finally {
    batches.dispose();
    body.dispose();
    lens.dispose();
    geometry.dispose();
  }
});

function fixture() {
  const id = 'aster-1';
  const left = { door: 'door_fl', vehicleId: id, entry: [-1.4, 0, 0], exit: [-1.8, 0, 0] };
  const right = { door: 'door_fr', entry: [1.4, 0, 0], exit: [1.8, 0, 0] };
  const car = { speed: 0, linear: [0, 0, 0], angular: [0, 0, 0], quaternion: [0, 0, 0, 1] };
  const log = [];
  const controls = [];
  let approach = true;
  const blocked = new Set();
  const interact = createVehicleInteraction({
    core: {
      setPart(id, door, target) { log.push([id, door, target]); return true; },
      setControls(id, input) { controls.push(input); },
      start() { return { started: false, reason: 'battery-flat' }; },
      stop(id) { log.push(['stop', id]); },
    },
    dynamics: {
      nearestEntry: () => left,
      enter(id, occupant, seat) { log.push(['enter', id, occupant, seat]); return { ok: true, door: left.door }; },
      state: () => car,
      seatPose: (_, name) => name === 'driver' ? left : right,
      exit() { return { ok: true, position: left.exit, facing: [-1, 0, 0] }; },
      releaseOccupant(id, occupant) { log.push(['release', id, occupant]); },
    },
    clearEntry: () => approach,
    escapeAnchors: () => [left, right],
    exitTarget: (_, anchor) => blocked.has(anchor.door) ? null : { position: anchor.exit, facing: [1, 0, 0] },
    placePlayer: (...args) => log.push(args),
    message: text => log.push(text),
  });
  return { id, left, right, car, log, controls, blocked, interact, obstructEntry() { approach = false; } };
}

test('entry requires a clear door, seats the player and reports a failed starter', () => {
  const { id, left, log, interact, controls } = fixture();
  assert.equal(interact.toggle([0, 0, 0]), true);
  assert.equal(interact.id, id);
  assert.deepEqual(log[0], ['enter', id, 'player', 'driver']);
  assert.deepEqual(log[1].slice(0, 2), [true, left.entry]);
  assert.equal(log[2], 'The battery is flat.');
  interact.controls({ forward: true, steer: 0 });
  assert.equal(controls.at(-1).throttle, 0);
  interact.step(0.7);
  assert.deepEqual(log.at(-1), [id, 'door_fl', 0]);
  interact.controls({ forward: true, steer: 0 });
  assert.equal(controls.at(-1).throttle, 1);
  const blocked = fixture();
  blocked.obstructEntry();
  assert.equal(blocked.interact.toggle([0, 0, 0]), false);
  assert.equal(blocked.interact.id, null);
});

test('exit preserves occupancy when moving or blocked and uses the clear opposite door', () => {
  const { id, right, car, log, blocked, interact } = fixture();
  interact.toggle([0, 0, 0]);
  car.linear = [0.8, 0, 0];
  assert.equal(interact.toggle(), false);
  car.linear = [0, 0, 0];
  blocked.add('door_fl');
  blocked.add('door_fr');
  assert.equal(interact.toggle(), false);
  assert.equal(interact.id, id);
  blocked.delete('door_fr');
  assert.equal(interact.toggle(), true);
  assert.ok(log.some(item => Array.isArray(item) && item[0] === 'release'));
  assert.deepEqual(log.at(-1).slice(0, 2), [false, right.exit]);
  assert.equal(interact.id, null);
  assert.equal(interact.protectedId, id);
  interact.step(0.7);
  assert.equal(interact.protectedId, null);
  assert.deepEqual(log.at(-1), [id, 'door_fr', 0]);
});

test('direction changes brake before applying torque in the opposite gear', () => {
  const input = { forward: false, reverse: true, brake: false, steer: 0, handbrake: false };
  assert.deepEqual(drivingControls(input, 3, false), { throttle: 0, brake: 1, steer: 0, gear: 1, handbrake: false });
  assert.equal(drivingControls(input, 0.1, false).gear, -1);
  assert.equal(drivingControls(input, 0.1, false).throttle, 0.6);
  assert.equal(drivingControls({ ...input, forward: true }, -2, false).brake, 1);
});

test('S brakes while rolling forward, then reverses once nearly stopped; W brakes a reversing car', () => {
  const s = { forward: false, reverse: false, brake: true, steer: 0, handbrake: false };
  assert.deepEqual(drivingControls(s, 12, false), { throttle: 0, brake: 1, steer: 0, gear: 1, handbrake: false });
  assert.deepEqual(drivingControls(s, 1.5, false), { throttle: 0, brake: 1, steer: 0, gear: 1, handbrake: false });
  assert.deepEqual(drivingControls(s, 0.8, false), { throttle: 0.6, brake: 0, steer: 0, gear: -1, handbrake: false });
  assert.deepEqual(drivingControls(s, -3, false), { throttle: 0.6, brake: 0, steer: 0, gear: -1, handbrake: false });
  const w = { ...s, forward: true, brake: false };
  assert.equal(drivingControls(w, -3, false).brake, 1);
  assert.equal(drivingControls(w, -3, false).throttle, 0);
  assert.deepEqual(drivingControls(w, -0.2, false), { throttle: 1, brake: 0, steer: 0, gear: 1, handbrake: false });
  // Both held: brake, no gear change.
  assert.deepEqual(drivingControls({ ...s, forward: true }, 5, false), { throttle: 0, brake: 1, steer: 0, gear: 1, handbrake: false });
});

test('burning cars and wrecks refuse a selected door before claiming the seat', () => {
  const { car, log, interact } = fixture();
  car.engineFire = true;
  assert.equal(interact.toggle([0, 0, 0]), false);
  assert.deepEqual(log, ['This vehicle is on fire.']);
  car.destroyed = true;
  assert.equal(interact.toggle([0, 0, 0]), false);
  assert.equal(log.at(-1), 'This vehicle is destroyed.');
  assert.equal(interact.id, null);
});

test('a stopped overturned car releases its driver at the first clear escape', () => {
  const { id, right, car, log, blocked, interact } = fixture();
  assert.equal(interact.toggle([0, 0, 0]), true);
  car.quaternion = [0, 0, 1, 0];
  car.angular = [0, 0, 0.9];
  assert.equal(interact.toggle(), false);
  car.angular = [0, 0, 0];
  blocked.add('door_fl');
  assert.equal(interact.toggle(), true);
  assert.deepEqual(log.at(-1).slice(0, 2), [false, right.exit]);
  interact.forget(id);
  assert.equal(interact.protectedId, null);
  assert.equal(interact.active, false);
});

test('AI recovery waits for three continuous settled seconds and resets after movement', () => {
  const { car } = fixture();
  const actor = {};
  car.quaternion = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  assert.deepEqual(updateTrafficRecovery(actor, car, 1), { tipped: true, ready: false });
  assert.equal(updateTrafficRecovery(actor, car, 3.99).ready, false);
  car.linear = [0.6, 0, 0];
  assert.equal(updateTrafficRecovery(actor, car, 4).ready, false);
  car.linear = [0, 0, 0];
  assert.equal(updateTrafficRecovery(actor, car, 5).ready, false);
  assert.equal(updateTrafficRecovery(actor, car, 8).ready, true);
  car.quaternion = [0, 0, 0, 1];
  assert.deepEqual(updateTrafficRecovery(actor, car, 9), { tipped: false, ready: false });
});

test('B11: a car left rolling with nobody aboard coasts, then parks once it comes to rest; a new occupant keeps it', () => {
  const { car, controls, interact } = fixture();
  const PARKED = { throttle: 0, brake: 1, steer: 0, gear: 1, handbrake: true };
  assert.equal(interact.toggle([0, 0, 0]), true);
  car.linear = [0, 0, 16];
  const coasting = interact.bail({ kind: 'bail' });
  assert.ok(coasting);
  assert.deepEqual(controls.at(-1), { throttle: 0, brake: 0, steer: 0, gear: 1, handbrake: false }, 'coasts on');
  interact.step(1 / 60);
  assert.equal(interact.coasting, 1, 'still rolling');
  // it bounced off a wall and creeps back at 1 km/h: parked
  car.linear = [0, 0, -0.28];
  interact.step(1 / 60);
  assert.deepEqual(controls.at(-1), PARKED);
  assert.equal(interact.coasting, 0);
  // a car another driver takes while it still rolls is theirs: it is not parked under them
  assert.equal(interact.toggle([0, 0, 0]), true);
  car.linear = [0, 0, 3];
  interact.release({ coast: true });
  car.occupants = { driver: 'npc-7' };
  car.linear = [0, 0, 0.1];
  const before = controls.length;
  interact.step(1 / 60);
  assert.equal(controls.length, before, 'no controls set under the new driver');
  assert.equal(interact.coasting, 0);
});
