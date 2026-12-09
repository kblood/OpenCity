import * as THREE from 'three';
import { WHEEL_NAMES } from '../../vendor/extensions/vehicle-dynamics/index.js';
import { vehicleModel } from '../vehicles/catalog.js';
import { PANELS } from './recording.js';

const mix = THREE.MathUtils.lerp;
const TWO_PI = Math.PI * 2;
const NO_ZONES = Object.freeze({});
const tint = new THREE.Color();
const q = new THREE.Quaternion();
const angleMix = (a, b, t) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

function interpolatePose(object, a, b, t) {
  for (let i = 0; i < 3; i++) object.position.setComponent(i, mix(a.position[i], b.position[i], t));
  object.quaternion.fromArray(a.quaternion).slerp(q.fromArray(b.quaternion), t);
}

function uninterrupted(a, b) {
  const [x, y, z] = a.position;
  return (x - b.position[0]) ** 2 + (y - b.position[1]) ** 2 + (z - b.position[2]) ** 2 < 20 ** 2;
}

function createFigures(parent) {
  const torso = new THREE.CapsuleGeometry(.18, .34, 3, 8).scale(1, 1, .67);
  const head = new THREE.IcosahedronGeometry(.14, 2).scale(.8, 1.15, .85);
  const sleeve = new THREE.CapsuleGeometry(.064, .33, 2, 6).translate(0, -.2, 0);
  const trouser = new THREE.CapsuleGeometry(.074, .37, 2, 6).translate(0, -.24, 0);
  const hair = new THREE.MeshStandardMaterial({ color: '#342820' });
  const shoe = new THREE.BoxGeometry(.13, .11, .26).translate(0, -.43, .04);
  const figures = [], free = [];
  return {
    make() {
      if (free.length) return free.pop();
      const root = new THREE.Group(), rig = new THREE.Group();
      const cloth = new THREE.MeshStandardMaterial({ roughness: .9 });
      const pants = new THREE.MeshStandardMaterial({ roughness: .95 });
      const skin = new THREE.MeshStandardMaterial({ roughness: .82 });
      const part = (geometry, material, x, y, z) => {
        const mesh = new THREE.Mesh(geometry, material);
        mesh.castShadow = true;
        mesh.position.set(x, y, z);
        rig.add(mesh);
        return mesh;
      };
      part(torso, cloth, 0, 1.18, 0);
      part(head, skin, 0, 1.59, 0);
      const arms = [-.21, .21].map(x => part(sleeve, cloth, x, 1.42, 0));
      const legs = [-.099, .099].map(x => {
        const leg = part(trouser, pants, x, .84, 0);
        leg.add(new THREE.Mesh(shoe, hair));
        return leg;
      });
      root.add(rig);
      parent.add(root);
      const figure = { root, rig, arms, legs, cloth, pants, skin };
      figures.push(figure);
      return figure;
    },
    release(figure) {
      figure.root.visible = false;
      free.push(figure);
    },
    dispose() {
      for (const { root, cloth, pants, skin } of figures) {
        root.removeFromParent();
        cloth.dispose(); pants.dispose(); skin.dispose();
      }
      torso.dispose(); head.dispose(); sleeve.dispose(); trouser.dispose(); shoe.dispose(); hair.dispose();
    },
  };
}

function animateFigure(figure, mode, phase, speed, time) {
  const { rig, arms, legs } = figure;
  const stride = Math.sin(phase / .88 * TWO_PI) * Math.min(.95, speed * .42);
  rig.rotation.x = mode === 'downed' ? -Math.PI / 2 : mode === 'cower' ? .5 : 0;
  rig.position.y = mode === 'sit' ? -.39 : mode === 'cower' ? -.39 : mode === 'downed' ? .15 : 0;
  legs[0].rotation.x = mode === 'sit' || mode === 'cower' ? -1.24 : stride;
  legs[1].rotation.x = mode === 'sit' || mode === 'cower' ? -1.24 : -stride;
  arms[0].rotation.x = mode === 'hands-up' ? -2.35 : -stride * .6;
  arms[1].rotation.x = mode === 'phone' || mode === 'report' ? -1.9 : mode === 'hands-up' || mode === 'hail' ? -2.35 :
    mode === 'talk' ? -.38 + Math.sin(time * .003) * .32 : stride * .6;
}

function createEffects(parent) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const gradient = ctx.createRadialGradient(32, 32, 2, 32, 32, 32);
  gradient.addColorStop(0, '#fff');
  gradient.addColorStop(.38, '#fffc');
  gradient.addColorStop(.7, '#fff5');
  gradient.addColorStop(1, '#fff0');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  const sprites = [];
  let used = 0;
  function sprite(x, y, z, width, height, color, alpha, rotation = 0) {
    let item = sprites[used++];
    if (!item) {
      item = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthWrite: false, transparent: true }));
      sprites.push(item);
      parent.add(item);
    }
    item.visible = true;
    item.position.set(x, y, z);
    item.scale.set(width, height, 1);
    item.material.color.set(color);
    item.material.opacity = alpha;
    item.material.rotation = rotation;
  }
  return {
    begin() { used = 0; },
    engine(at, stage, burning, seconds, seed) {
      if ((!stage || stage === 'clean') && !burning) return;
      const dark = stage !== 'light';
      for (let i = 0; i < (dark ? 7 : 4); i++) {
        const age = ((seconds * .58 + i / 7 + seed) % 1 + 1) % 1;
        const sway = Math.sin(i * 19 + seed) * age;
        sprite(at.x + sway * .52 + age * .28, at.y + age * (dark ? 2.8 : 1.55), at.z + Math.cos(i * 8) * age * .42,
          .32 + age * 1.45, .35 + age * 1.2, dark ? '#4f5050' : '#c1c3ba', (1 - age) * (dark ? .56 : .33), sway);
      }
      if (!burning) return;
      for (let i = 0; i < 5; i++) {
        const age = ((seconds * (1.7 + i * .12) + seed + i * .35) % 1 + 1) % 1;
        sprite(at.x + (i - 2) * .15, at.y + age * .95, at.z + Math.sin(i) * .24,
          .37 + age * .25, 1.06 - age * .28, i % 2 ? '#f99527' : '#ffba44', (1 - age) * .82, Math.sin(i * 4) * .37);
      }
    },
    explosion([x, y, z], age, radius) {
      for (let i = 0; i < 15; i++) {
        const r = Math.min(7, radius ?? 5) * age * (.5 + (i % 3) * .18);
        const size = .65 + Math.min(2.5, age * 3);
        sprite(x + Math.cos(i * 2.4) * r, y + age * (2 + i % 3), z + Math.sin(i * 2.4) * r,
          size, size, age < .24 ? '#ffb248' : '#535150', (1 - age) * .72, i);
      }
    },
    end() { for (let i = used; i < sprites.length; i++) sprites[i].visible = false; },
    dispose() {
      for (const sprite of sprites) { sprite.removeFromParent(); sprite.material.dispose(); }
      texture.dispose();
    },
  };
}

function createCar(vehicles, scene, slot, quality, wake, hero, figures) {
  const model = vehicleModel(slot.modelId);
  const root = new THREE.Group();
  const pose = new THREE.Object3D();
  const paint = vehicles.createReplayModel(slot.modelId, slot.paint, root, wake, quality);
  // The hero always uses the close mesh so its damage can be seen from any angle.
  paint.setLOD(hero ? 0 : quality === 'LOW' ? 2 : 1);
  scene.add(root);
  const state = {
    position: new Float32Array(3), quaternion: new Float32Array(4), wheels: [],
    tires: Object.fromEntries(WHEEL_NAMES.map(wheel => [wheel, {}])),
  };
  const hubs = WHEEL_NAMES.map(() => ({ position: new Float32Array(3) }));
  const core = { parts: Object.fromEntries(PANELS.get(slot.modelId).map(part => [part, { fraction: 0 }])), controls: {} };
  const drivers = [null, null];
  return { root, pose, paint, model, state, core, hubs, drivers, modelId: slot.modelId, color: slot.paint, hero,
    setOccupied(mask) {
      for (let i = 0; i < 2; i++) {
        const seat = i === 0 ? model.driver : model.passenger;
        if (!seat) continue;
        const existing = drivers[i];
        if (!(mask & (1 << i))) {
          if (existing) existing.root.visible = false;
          continue;
        }
        const driver = existing ?? (drivers[i] = figures.make());
        driver.cloth.color.set('#536670');
        driver.skin.color.set('#9b765b');
        driver.pants.color.set('#303638');
        const scale = .76;
        driver.root.scale.setScalar(scale);
        driver.root.quaternion.fromArray(state.quaternion);
        driver.root.position.fromArray(seat.position).applyQuaternion(driver.root.quaternion).add(pose.position);
        driver.rig.rotation.x = 0;
        driver.rig.position.y = Math.min(-.62, (model.roofHeight - seat.position[1] - .22) / scale - 1.59);
        for (const leg of driver.legs) leg.rotation.x = -1.45;
        for (const arm of driver.arms) arm.rotation.x = -.95;
        driver.root.visible = root.visible;
      }
    },
    dispose() {
      for (const driver of drivers) if (driver) figures.release(driver);
      paint.dispose();
      root.removeFromParent();
    },
  };
}

function applyCar(car, a, b, t, damage) {
  const { paint, state, core, hubs, pose } = car;
  interpolatePose(pose, a, b, t);
  pose.position.toArray(state.position);
  pose.quaternion.toArray(state.quaternion);
  state.health = damage?.health ?? a.health;
  state.destroyed = state.health === 0;
  state.zones = damage?.zones ?? a.zones ?? NO_ZONES;
  state.tireRideDropM = mix(a.drop, b.drop, t);
  state.steerRad = mix(a.steer, b.steer, t);
  for (let i = 0; i < WHEEL_NAMES.length; i++) {
    const tire = state.tires[WHEEL_NAMES[i]];
    tire.state = damage?.tires?.[WHEEL_NAMES[i]]?.state ?? (a.detachedMask & (1 << i) ? 'detached' : 'intact');
    tire.radiusScale = mix(a.tireScale[i], b.tireScale[i], t);
    tire.radiusDropM = mix(a.tireDrop[i], b.tireDrop[i], t);
    const hub = hubs[i], index = i * 3;
    state.wheels[i] = (a.wheelMask & (1 << i)) ? hub : undefined;
    for (let j = 0; j < 3; j++) hub.position[j] = b.wheelMask & (1 << i) ? mix(a.hubs[index + j], b.hubs[index + j], t) : a.hubs[index + j];
  }
  const keys = PANELS.get(a.modelId);
  for (let i = 0; i < keys.length; i++) core.parts[keys[i]].fraction = mix(a.panels[i], b.panels[i], t);
  core.wheelAngle = a.wheelMask && b.wheelMask && Math.abs(b.roll - a.roll) < 14 ?
    mix(a.roll, b.roll, t) : angleMix(a.roll, b.roll, t);
  core.controls.brake = a.brake;
  core.controls.gear = a.gear;
  core.lights = a.lights;
  core.electrics = a.electrics;
  core.indicators = a.indicators;
  core.indicatorPhase = a.phase;
  paint.setReplayDamage(damage);
  paint.update(state, core);
  car.setOccupied(a.occupied);
}

const match = (list, count, key, generation) => {
  for (let i = 0; i < count; i++) {
    if (list[i].id === key && list[i].generation === generation) return list[i];
  }
  return null;
};

export function createReplayStage({ playScene, scenery, session, vehicles, quality, wake }) {
  const scene = new THREE.Scene();
  scene.background = playScene.background;
  scene.fog = playScene.fog;
  scene.environment = playScene.environment;
  scene.environmentIntensity = playScene.environmentIntensity;
  scene.add(...scenery);
  const carSlots = new Map(), personSlots = [], fragments = [];
  const figures = createFigures(scene);
  const effects = createEffects(scene);
  const glass = new THREE.TetrahedronGeometry(.093);
  const panel = new THREE.BoxGeometry(.46, .06, .24);
  const wheel = new THREE.CylinderGeometry(.31, .31, .21, 12).rotateZ(Math.PI / 2);
  const debrisMaterial = new THREE.MeshStandardMaterial({ color: '#424844', roughness: .84 });
  const glassMaterial = new THREE.MeshStandardMaterial({ color: '#badbe0', metalness: .24, roughness: .19 });
  const focus = new THREE.Vector3(), engine = new THREE.Vector3();
  let heading = 0, speed = 0, playerId = null, at = session.start;
  const damageByCar = new Map(), fxByCar = new Map(), explosions = [];
  for (const event of session.timeline) {
    const { type, id } = event;
    const index = type === 'damage' ? damageByCar : ['stage', 'fire', 'extinguished'].includes(type) ? fxByCar : null;
    if (index) {
      if (!index.has(id)) index.set(id, []);
      index.get(id).push(event);
    }
    if (type === 'explosion') explosions.push(event);
  }
  return {
    scene, focus,
    get heading() { return heading; },
    get speed() { return speed; },
    update(cursor) {
      at = cursor;
      const { a, b, t } = session.bracket(cursor);
      const base = t === 1 ? b : a;
      const gap = Math.hypot(a.focus[0] - b.focus[0], a.focus[1] - b.focus[1], a.focus[2] - b.focus[2]);
      for (let i = 0; i < 3; i++) focus.setComponent(i, gap < 20 ? mix(a.focus[i], b.focus[i], t) : base.focus[i]);
      playerId = base.playerCar;
      heading = speed = 0;
      // Snapshot membership changes at the later sample. Match by ID, never by slot order.
      for (const car of carSlots.values()) car.seen = false;
      effects.begin();
      for (let i = 0; i < base.carCount; i++) {
        const slot = base.cars[i], hero = slot.id === playerId;
        let car = carSlots.get(slot.id);
        if (car && (car.modelId !== slot.modelId || car.color !== slot.paint || (hero && !car.hero))) {
          car.dispose();
          car = null;
        }
        if (!car) {
          car = createCar(vehicles, scene, slot, quality, wake, hero, figures);
          carSlots.set(slot.id, car);
        }
        car.seen = car.root.visible = true;
        const other = (base === a && match(b.cars, b.carCount, slot.id)) || slot;
        const blend = other.modelId === slot.modelId && uninterrupted(slot, other) ? t : 0;
        let damage = slot.damage;
        for (const event of damageByCar.get(slot.id) ?? []) {
          if (event.time > cursor) break;
          if (event.time >= base.time) damage = event.data;
        }
        applyCar(car, slot, other.modelId === slot.modelId ? other : slot, blend, damage);
        q.fromArray(car.state.quaternion);
        engine.set(0, 0, 1).applyQuaternion(q);
        if (hero) {
          focus.fromArray(car.state.position);
          heading = Math.atan2(engine.x, engine.z);
          speed = mix(slot.speed, other.speed, blend);
        }
        let stage = slot.stage, burning = slot.fire;
        for (const event of fxByCar.get(slot.id) ?? []) {
          if (event.time > cursor) break;
          if (event.time < base.time) continue;
          if (event.type === 'stage') stage = event.data;
          else burning = event.type === 'fire';
        }
        if (burning || (stage && stage !== 'clean')) {
          engine.fromArray(car.model.engine).applyQuaternion(q);
          engine.x += car.state.position[0]; engine.y += car.state.position[1]; engine.z += car.state.position[2];
          effects.engine(engine, stage, burning, cursor * .001, i * .194);
        }
      }
      for (const [id, car] of carSlots) {
        if (car.seen) continue;
        car.dispose();
        carSlots.delete(id);
      }
      for (let i = 0; i < base.peopleCount; i++) {
        const slot = base.people[i];
        const other = (base === a && match(b.people, b.peopleCount, slot.id, slot.generation)) || slot;
        const person = personSlots[i] ?? (personSlots[i] = figures.make());
        person.root.visible = true;
        person.root.scale.setScalar(1);
        interpolatePose(person.root, slot, other, uninterrupted(slot, other) ? t : 0);
        person.cloth.color.fromArray(slot.color);
        person.pants.color.copy(person.cloth.color).lerp(tint.set('#33373c'), .75);
        person.skin.color.fromArray(slot.skin);
        const speed = mix(slot.speed, other.speed, t);
        const phase = slot.id === 'player' ? cursor / 1000 * (speed || 1) : mix(slot.phase, other.phase, t);
        animateFigure(person, slot.mode, phase, speed, cursor);
        if (!playerId && slot.id === 'player') {
          engine.set(0, 0, 1).applyQuaternion(person.root.quaternion);
          heading = Math.atan2(engine.x, engine.z);
        }
      }
      for (let i = base.peopleCount; i < personSlots.length; i++) personSlots[i].root.visible = false;
      for (let i = 0; i < base.debrisCount; i++) {
        const slot = base.debris[i];
        const other = (base === a && match(b.debris, b.debrisCount, slot.id)) || slot;
        let fragment = fragments[i];
        if (!fragment) {
          fragment = fragments[i] = new THREE.Mesh(glass, glassMaterial);
          scene.add(fragment);
        }
        fragment.geometry = slot.kind === 'wheel' ? wheel : slot.kind === 'glass' ? glass : panel;
        fragment.material = slot.kind === 'glass' ? glassMaterial : debrisMaterial;
        fragment.visible = true;
        interpolatePose(fragment, slot, other, t);
      }
      for (let i = base.debrisCount; i < fragments.length; i++) fragments[i].visible = false;
      for (const { time, data } of explosions) {
        const age = (cursor - time) / 1400;
        if (age >= 0 && age < 1) effects.explosion(data.position, age, data.radius);
      }
      effects.end();
    },
    inspect() {
      return { cursor: at, playerId, cars: [...carSlots].map(([id, car]) => ({
        id, position: Array.from(car.state.position), lod: car.paint.lod, damage: car.paint.damageStats,
      })) };
    },
    dispose() {
      for (const car of carSlots.values()) car.dispose();
      figures.dispose();
      effects.dispose();
      glass.dispose(); panel.dispose(); wheel.dispose(); glassMaterial.dispose(); debrisMaterial.dispose();
      playScene.add(...scenery);
    },
  };
}
