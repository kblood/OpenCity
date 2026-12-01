import * as THREE from 'three';
import { createThermalSystem } from '../../vendor/extensions/thermal/index.js';
import { createPoolsSystem } from '../../vendor/extensions/pools/index.js';
import { createSmokeSystem } from '../../vendor/extensions/smoke/index.js';
import { createFlowSystem } from '../../vendor/extensions/flow/index.js';
import { COLLISION } from '../physics.js';
import { vehicleModel } from '../vehicles/catalog.js';

const OUTDOORS = 'city-outdoors';
const UP = [0, 1, 0];
const FUSE = 3.2;
const BLAST_RADIUS = 8;
const MAX_POOLS = 24;
const LEAK_ML = 1800;
const LEAK_RATE = 300;

export function createVehicleFire({ scene, city, vehicles, physics, fx, emit, onBlast }) {
  const pending = [];
  const thermal = createThermalSystem({
    emit(name, detail) { if (name === 'thermal:blast') pending.push(detail); },
  });
  const size = city.cityEdge + 4;
  thermal.addRoom(OUTDOORS, { ceiling: 16, volume: (size * 2) ** 2 * 16 });
  thermal.addVent('sky', { a: OUTDOORS, open: 1, flow: 200 });
  const pools = createPoolsSystem({ thermal, maxPools: MAX_POOLS, mergeDistance: 0.6 });
  const smoke = createSmokeSystem({ THREE, scene, thermal });
  smoke.addRoomBounds(OUTDOORS, { min: [-size, 0, -size], max: [size, 16, size] });
  const geometry = new THREE.CircleGeometry(1, 15).rotateX(-Math.PI / 2);
  const material = new THREE.MeshStandardMaterial({ color: '#3e3628', transparent: true, opacity: 0.67,
    roughness: 0.51, metalness: 0.13, depthWrite: false });
  const wet = new THREE.InstancedMesh(geometry, material, MAX_POOLS);
  wet.count = 0;
  wet.visible = false;
  wet.frustumCulled = false;
  wet.name = 'Road fuel pools';
  scene.add(wet);
  const transform = new THREE.Object3D();
  const live = new Map();
  const poolFlames = new Set();
  let quality;
  let poolDirty = false;
  let burningPools = false;
  let clock = 0;
  let smokeTail = 0;
  let exploded = 0;

  function localPoint(car, x, y, z) {
    return new THREE.Vector3(x, y, z).applyQuaternion(new THREE.Quaternion().fromArray(car.quaternion))
      .add(new THREE.Vector3().fromArray(car.position)).toArray();
  }

  function record(id) {
    if (!live.has(id)) live.set(id, { id, fireId: `${id}-engine`, burning: false, leakMl: 0, flow: null });
    return live.get(id);
  }

  function ground(car) {
    const [x, y, z] = localPoint(car, ...vehicleModel(car.modelId).leak);
    const hit = physics.raycast([x, y + 0.3, z], [x, y - 4, z], { mask: COLLISION.city });
    if (!hit || hit.normal[1] < 0.65) return null;
    return { position: [hit.point[0], hit.point[1] + 0.012, hit.point[2]], roomId: OUTDOORS, surfaceId: hit.surface };
  }

  function startLeak(id) {
    const entry = record(id);
    if (entry.flow || entry.leakMl >= LEAK_ML) return;
    const car = vehicles.combatCars.find(car => car.id === id);
    const target = ground(car);
    if (!target) return;
    entry.flow = createFlowSystem({
      supply: vehicles.fuelPort(id),
      apply(receipt) {
        const pool = pools.deposit(receipt);
        entry.leakMl += receipt.ml;
        if (entry.burning) pools.ignite(pool.id);
        poolDirty = true;
      },
    });
    entry.flow.add(id, { tankId: id, sourceKey: `vehicle:${id}:fuel`, rateMlPerSecond: LEAK_RATE, target });
    entry.flow.pulse(id, 80);
    emit('combat:fuel-leak', { id, ml: entry.leakMl });
  }

  function startFire(id, point) {
    const entry = record(id);
    if (entry.burning) return;
    const car = vehicles.combatCars.find(car => car.id === id);
    if (!car) return;
    entry.burning = true;
    const position = localPoint(car, ...vehicleModel(car.modelId).engine);
    thermal.add(entry.fireId, {
      position, roomId: OUTDOORS, fuelJ: 150_000, ignition: 140, burnPower: 7500,
      heatCapacity: 900, smokeYield: 0.0004,
      blast: { fuseSeconds: FUSE, radius: BLAST_RADIUS, strength: 22 },
    });
    thermal.ignite(entry.fireId);
    fx.addFlame({ id: entry.fireId, position, normal: UP, size: 1.03, intensity: 1.17 });
    emit('combat:engine-fire', { id, point: point ?? position });
  }

  function syncPools() {
    poolDirty = false;
    const seen = new Set();
    const states = pools.visible(MAX_POOLS);
    burningPools = states.some(pool => pool.burning);
    const list = states.slice(0, quality.people * 3);
    wet.count = list.length;
    wet.visible = list.length > 0;
    list.forEach((pool, i) => {
      transform.position.fromArray(pool.position);
      transform.scale.set(Math.max(0.10, pool.radius), 1, Math.max(0.10, pool.radius) * 1.18);
      transform.updateMatrix();
      wet.setMatrixAt(i, transform.matrix);
      if (!pool.burning) return;
      seen.add(pool.id);
      const size = Math.min(1.3, Math.max(0.28, pool.radius * 1.3));
      if (!fx.moveFlame(pool.id, pool.position, size, 0.9)) {
        fx.addFlame({ id: pool.id, position: pool.position, normal: UP, size, intensity: 0.9 });
      }
    });
    wet.instanceMatrix.needsUpdate = true;
    for (const id of poolFlames) if (!seen.has(id)) fx.removeFlame(id);
    poolFlames.clear();
    for (const id of seen) poolFlames.add(id);
  }

  function explode(event) {
    const entry = [...live.values()].find(record => record.fireId === event.id);
    if (!entry) return;
    const car = vehicles.combatCars.find(car => car.id === entry.id);
    const position = localPoint(car, 0, 1.05, 0);
    entry.burning = false;
    entry.flow?.dispose();
    entry.flow = null;
    entry.leakMl = LEAK_ML;
    fx.removeFlame(entry.fireId);
    thermal.remove(entry.fireId);
    smokeTail = 3;
    exploded++;
    if (quality.decals) {
      const target = ground(car);
      if (target) fx.scorch(target.position, UP, 2.8);
    }
    fx.spark(position, UP, 56, { speed: 9, spread: 0.95, life: 0.7, size: 0.16 });
    fx.spark(position, UP, 28, { kind: 'puff', speed: 3.2, spread: 1, life: 1.4, size: 0.95 });
    onBlast({ id: entry.id, position, radius: event.radius });
  }

  return {
    leak: startLeak,
    fire: startFire,
    forget(id) {
      const entry = live.get(id);
      if (!entry) return;
      entry.flow?.dispose();
      if (entry.burning) {
        fx.removeFlame(entry.fireId);
        thermal.remove(entry.fireId);
      }
      live.delete(id);
    },
    setQuality(next) { quality = next; smoke.setQuality(next.smoke); poolDirty = true; },
    tick(dt) {
      if (!this.active && !poolDirty) return false;
      clock += dt;
      if (clock >= 0.10) {
        const cars = vehicles.combatCars;
        for (const entry of live.values()) {
          if (!entry.burning && !entry.flow) continue;
          const car = cars.find(car => car.id === entry.id);
          if (entry.burning) {
            const at = localPoint(car, ...vehicleModel(car.modelId).engine);
            thermal.setPosition(entry.fireId, at);
            if (!fx.moveFlame(entry.fireId, at, 1.03, 1.17)) {
              fx.addFlame({ id: entry.fireId, position: at, normal: UP, size: 1.03, intensity: 1.17 });
            }
          }
          if (entry.flow) {
            const target = ground(car);
            const volume = Math.min(LEAK_ML - entry.leakMl, LEAK_RATE * clock);
            const result = target && entry.flow.pulse(entry.id, volume, target);
            if (entry.leakMl >= LEAK_ML || result?.ml === 0) {
              entry.flow.dispose();
              entry.flow = null;
            }
          }
        }
        const burning = burningPools || [...live.values()].some(entry => entry.burning);
        if (burning || smokeTail > 0) {
          thermal.step(clock);
          smoke.step(clock);
          smokeTail = Math.max(0, smokeTail - clock);
          poolDirty = true;
        }
        clock = 0;
      }
      // Fuses may expire in the same thermal step. Spread their effects and
      // vehicle damage across rendered frames while keeping fuse order.
      if (pending.length) explode(pending.shift());
      if (poolDirty) syncPools();
      return true;
    },
    get active() {
      return pending.length > 0 || smokeTail > 0 || burningPools ||
        [...live.values()].some(entry => entry.burning || entry.flow);
    },
    stats() {
      return { burning: [...live.values()].filter(entry => entry.burning).map(entry => entry.id),
        leaking: [...live.values()].filter(entry => entry.flow).map(entry => entry.id),
        pools: pools.visible(MAX_POOLS), smoke: smoke.stats().particles, exploded };
    },
    clear() {
      for (const entry of live.values()) {
        entry.flow?.dispose();
        if (entry.burning) {
          fx.removeFlame(entry.fireId);
          thermal.remove(entry.fireId);
        }
      }
      for (const id of poolFlames) fx.removeFlame(id);
      live.clear();
      poolFlames.clear();
      pending.length = 0;
      pools.clear();
      smoke.clear();
      wet.visible = false;
      wet.count = 0;
      smokeTail = clock = 0;
      poolDirty = burningPools = false;
    },
    dispose() {
      this.clear();
      pools.dispose();
      smoke.dispose();
      thermal.dispose();
      wet.removeFromParent();
      wet.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
