// Transit visuals. Buses are the GameSystems city bus (vehicle-render/city-bus.js and bus-fleet.js): a 12 m low-floor bus at real
// size, drawn as instances with four levels of detail, doors that open at stops, turning wheels, lamps and a destination display
// that shows the line and the end of the leg. Trains are still procedural boxes with a window band, wheels, lights and a sign.
// A game with its own models hands them in: models.bus(line, tier) / models.train(line, tier) -> { root, set(pose, state), dispose() }.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { skipHidden } from '../../vendor/extensions/lod/matrix-cache.js';
import { createBusFleet } from '../../vendor/extensions/vehicle-render/index.js';
import { visualLOD } from '../vehicles/parking.js';
import { QUALITY } from '../quality.js';

// A bus is about 2.6 times a car's length: it keeps each mesh level this much farther than a car does (vehicles/parking.js CAR_LOD,
// which L1-perf tunes per tier), and past the car's LOD2 range it draws its far level instead of an impostor.
export const BUS_LOD_SCALE = 1.6;
export const busLevel = (distance, tier, current) => {
  const level = visualLOD(distance / BUS_LOD_SCALE, tier, { currentLOD: current === 3 ? 'impostor' : current, limit: Infinity });
  return level === 'impostor' || level === null ? 3 : level;
};
/** The display text of a bus run: the line and the last stop of the leg it is on. */
export const busSign = (line, leg = 0) => ({ route: line.id, destination: line.legs?.[leg]?.stops?.at(-1)?.name ?? line.headsign ?? line.name });

const materials = new Map();
const material = (color, options = {}) => {
  const key = color + JSON.stringify(options);
  if (!materials.has(key)) materials.set(key, new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.05, ...options }));
  return materials.get(key);
};
const boxGeometry = new THREE.BoxGeometry(1, 1, 1);
const wheelGeometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 14).rotateZ(Math.PI / 2);
const signs = new Map();
const signMaterials = new Map();
const merged = new Map();

/** L1-perf2: one draw per material per vehicle group instead of one per box. The lamp and door meshes stay in `lights` (their
 *  shared material is what set() changes), the merged geometry is cached per vehicle shape and never per run. */
function mergeParts(group, key) {
  const byMaterial = new Map();
  for (const child of group.children) {
    if (!child.isMesh) continue;
    if (!byMaterial.has(child.material)) byMaterial.set(child.material, []);
    byMaterial.get(child.material).push(child);
  }
  for (const [mat, meshes] of byMaterial) {
    if (meshes.length < 2) continue;
    const id = `${key}|${mat.uuid}`;
    if (!merged.has(id)) {
      merged.set(id, mergeGeometries(meshes.map(mesh => { mesh.updateMatrix(); return mesh.geometry.clone().applyMatrix4(mesh.matrix); })));
    }
    for (const mesh of meshes) group.remove(mesh);
    const mesh = new THREE.Mesh(merged.get(id), mat);
    mesh.castShadow = false;
    group.add(mesh);
  }
}

function signTexture(line) {
  const key = line.id;
  if (signs.has(key)) return signs.get(key);
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 64;
  const g = canvas.getContext('2d');
  g.fillStyle = '#120a00'; g.fillRect(0, 0, 256, 64);
  g.fillStyle = line.color; g.fillRect(0, 0, 70, 64);
  g.fillStyle = '#ffffff'; g.font = 'bold 40px sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center';
  g.fillText(line.id, 35, 34);
  g.fillStyle = '#ffb347'; g.font = 'bold 22px sans-serif'; g.textAlign = 'left';
  g.fillText(line.name.slice(0, 15), 78, 34);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  signs.set(key, texture);
  return texture;
}

function part(parent, color, x, y, z, sx, sy, sz, options) {
  const mesh = new THREE.Mesh(boxGeometry, typeof color === 'string' ? material(color, options) : color);
  mesh.position.set(x, y, z);
  mesh.scale.set(sx, sy, sz);
  mesh.castShadow = false;
  parent.add(mesh);
  return mesh;
}

/** A body segment of `length` m along +Z. `front`/`back`: which end faces the way of travel (nose, lights). */
function body(parent, { length, width, height, floor, color, tier, front = true, back = true, doors = 2 }) {
  const lower = floor + height * 0.42;
  part(parent, color, 0, floor + height * 0.21, 0, width, height * 0.42, length);
  part(parent, '#26323d', 0, floor + height * 0.66, 0, width + 0.02, height * 0.34, length - 0.5, { roughness: 0.25, metalness: 0.3 });
  part(parent, '#d7dadd', 0, floor + height * 0.86, 0, width - 0.1, height * 0.16, length - 0.2);
  if (tier === 'MINIMAL') return null;
  const lights = {};
  if (front) {
    part(parent, '#26323d', 0, floor + height * 0.58, length / 2 + 0.005, width - 0.2, height * 0.5, 0.02, { roughness: 0.2, metalness: 0.3 });
    if (tier !== 'LOW') {
      lights.head = [-1, 1].map(side => part(parent, '#fff5cc', side * (width / 2 - 0.35), floor + height * 0.22, length / 2 + 0.02, 0.34, 0.2, 0.05, { emissive: '#fff0b0', emissiveIntensity: 0.15 }));
    }
  }
  if (back && tier !== 'LOW') lights.tail = [-1, 1].map(side => part(parent, '#aa1111', side * (width / 2 - 0.3), floor + height * 0.22, -length / 2 - 0.02, 0.3, 0.16, 0.05, { emissive: '#ff2200', emissiveIntensity: 0.25 }));
  if (tier === 'HIGH') {
    // door seams on the right side (the kerb side), lit while the doors are open
    lights.doors = [];
    for (let i = 0; i < doors; i++) {
      const z = length * (doors === 1 ? 0 : (i / (doors - 1) - 0.5) * 0.6);
      lights.doors.push(part(parent, '#314048', width / 2 + 0.01, floor + height * 0.4, z, 0.03, height * 0.7, Math.min(1.5, length / (doors + 1) * 0.5), { emissive: '#40ff80', emissiveIntensity: 0 }));
    }
  }
  void lower;
  return lights;
}

function wheels(parent, { length, width, radius, tier, count = 3 }) {
  if (tier === 'MINIMAL' || tier === 'LOW') return;
  for (let i = 0; i < count; i++) {
    const z = length * (count === 1 ? 0 : (i / (count - 1) - 0.5) * 0.72);
    for (const side of [-1, 1]) {
      const wheel = new THREE.Mesh(wheelGeometry, material('#14161a', { roughness: 0.9 }));
      wheel.position.set(side * (width / 2 - 0.12), radius, z);
      wheel.scale.set(0.3, radius * 2, radius * 2);
      parent.add(wheel);
    }
  }
}

function sign(parent, line, x, y, z, width, tier, face = 1) {
  if (tier === 'MINIMAL' || tier === 'LOW') return;
  const texture = signTexture(line);
  if (!texture) return;
  if (!signMaterials.has(line.id)) signMaterials.set(line.id, new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(width, width / 4), signMaterials.get(line.id));
  plane.position.set(x, y, z + 0.03 * face);
  if (face < 0) plane.rotation.y = Math.PI;
  parent.add(plane);
}

/** What a rider sees: the shell is hidden and a floor, waist-high walls, pillars and benches stand in its place (no roof, so the
 *  camera is never inside geometry). Real models bring their own interiors; this is the placeholder behind the same flag. */
function cabin({ length, width, floor, color, benches }) {
  const group = new THREE.Group();
  group.visible = false;
  part(group, '#3b4249', 0, floor - 0.05, 0, width, 0.12, length);
  for (const side of [-1, 1]) {
    part(group, color, side * (width / 2 - 0.04), floor + 0.5, 0, 0.08, 1.0, length);
    part(group, '#26323d', side * (width / 2 - 0.04), floor + 1.08, 0, 0.06, 0.1, length);
    for (let i = 0; i < 5; i++) part(group, '#d7dadd', side * (width / 2 - 0.05), floor + 1.15, length * (i / 4 - 0.5) * 0.92, 0.07, 2.0, 0.07);
    if (benches) part(group, '#7a5b3a', side * (width / 2 - 0.4), floor + 0.45, 0, 0.5, 0.1, length * 0.8);
  }
  for (const end of [-1, 1]) part(group, color, 0, floor + 0.5, end * (length / 2 - 0.04), width, 1.0, 0.08);
  mergeParts(group, `cabin:${length}:${width}:${floor}:${color}:${benches}`);
  return group;
}

/** A train of `cars` bodies; set() takes the car poses front car first. */
export function createTrainVisual(line, tier = 'MEDIUM') {
  const cars = line.vehicle.cars ?? 3;
  const carLength = (line.vehicle.length ?? 27) / cars - 0.3;
  const root = new THREE.Group();
  root.name = `train:${line.id}`;
  const bodies = [];
  const lamps = [];
  const insides = [];
  for (let i = 0; i < cars; i++) {
    const group = new THREE.Group();
    group.rotation.order = 'YXZ';
    const lights = body(group, { length: carLength, width: 2.8, height: 3.5, floor: 0.7, color: line.color, tier, front: i === 0, back: i === cars - 1, doors: 3 });
    wheels(group, { length: carLength, width: 2.4, radius: 0.45, tier: tier === 'LOW' ? 'LOW' : 'MEDIUM', count: 2 });
    if (i === 0) sign(group, line, 0, 3.7, carLength / 2 - 0.02, 1.9, tier);
    if (i === cars - 1) sign(group, line, 0, 3.7, -carLength / 2 + 0.02, 1.9, tier, -1);
    const inside = cabin({ length: carLength, width: 2.8, floor: 0.7, color: line.color, benches: true });
    mergeParts(group, `train:${line.id}:${carLength}:${tier}:${i === 0}:${i === cars - 1}`);
    const shell = new THREE.Group();
    while (group.children.length) shell.add(group.children[0]);
    group.add(shell, inside);
    root.add(group);
    bodies.push(group);
    lamps.push(lights);
    insides.push({ shell, inside });
  }
  return {
    root, kind: 'train', tier,
    set(poses, { doors = false, lampsOn = false, ridden = false } = {}) {
      bodies.forEach((group, i) => {
        const here = ridden && i === poses.length >> 1;
        insides[i].shell.visible = !here;
        insides[i].inside.visible = here;
        const pose = poses[Math.min(i, poses.length - 1)];
        group.position.set(pose.x, pose.y ?? 0, pose.z);
        group.rotation.set(pose.pitch ?? 0, pose.yaw, 0);
        const lights = lamps[i];
        if (lights?.doors) for (const door of lights.doors) door.material.emissiveIntensity = doors ? 1 : 0;
        if (lights?.head) for (const lamp of lights.head) lamp.material.emissiveIntensity = lampsOn ? 1.8 : 0.3;
      });
    },
    dispose() { root.removeFromParent(); },
  };
}

export function createVehicleVisual(kind, line, tier, models) {
  // a game with real models hands them in: models.bus(line, tier) / models.train(line, tier) -> { root, set, dispose }
  return models?.[kind]?.(line, tier) ?? (kind === 'train' ? createTrainVisual(line, tier) : null);
}

/**
 * Pooled drawing of runs: buses join the bus fleet when a run is first drawn and leave it when it stops being drawn; trains get a
 * visual each. `observer()` is where levels of detail are measured from (the camera); `beams` the headlight pools and spots.
 */
export function createTransitVisuals({ scene, tier = 'MEDIUM', models, observer, beams }) {
  const root = new THREE.Group();
  root.name = 'Transit';
  // L1-perf2: the hidden cabins and shells (what a rider does not see) are not walked by the scene update until shown.
  skipHidden(root);
  scene.add(root);
  const live = new Map();
  const fleet = createBusFleet({ parent: root, shadows: QUALITY[tier]?.shadows ?? false });
  const levels = new Map(); // run id -> the bus's level of detail
  const point = new THREE.Vector3(), forward = new THREE.Vector3();
  const [, lampY, lampZ] = fleet.spec.headlamp;
  let quality = tier, last = null;
  return {
    root, fleet,
    get count() { return live.size + fleet.count; },
    setQuality(next) {
      if (next === quality) return;
      quality = next;
      fleet.setShadows(QUALITY[next]?.shadows ?? false);
      for (const item of live.values()) item.dispose();
      live.clear();
    },
    /** `items`: [{ run, line, kind, pose|poses, state }] to draw this frame; `now` in seconds; `lampsOn` night lighting. */
    sync(items, { now, lampsOn = items[0]?.state.lampsOn ?? false } = {}) {
      const seen = new Set();
      const eye = observer?.();
      const dt = last === null || now === undefined ? 0 : Math.min(0.25, Math.max(0, now - last));
      if (now !== undefined) last = now;
      fleet.setLights({ night: lampsOn });
      for (const item of items) {
        const id = item.run.id;
        seen.add(id);
        const custom = item.kind === 'bus' && models?.bus;
        if (item.kind === 'bus' && !custom) {
          const { pose, state, line } = item;
          const sign = busSign(line, item.run.leg);
          if (!fleet.has(id)) fleet.add(id, { accent: line.color, ...sign });
          else fleet.sign(id, sign.route, sign.destination);
          const distance = eye ? Math.hypot(pose.x - eye.x, (pose.y ?? 0) - eye.y, pose.z - eye.z) : 0;
          const lod = state.ridden ? 0 : busLevel(distance, quality, levels.get(id));
          levels.set(id, lod);
          fleet.set(id, { x: pose.x, y: pose.y ?? 0, z: pose.z, yaw: pose.yaw, pitch: pose.pitch ?? 0, lod, doors: state.doors, braking: state.braking, cutaway: state.ridden });
          if (beams && lampsOn && lod < 3) {
            const sin = Math.sin(pose.yaw), cos = Math.cos(pose.yaw);
            forward.set(sin, 0, cos);
            point.set(pose.x + sin * lampZ, (pose.y ?? 0) + lampY, pose.z + cos * lampZ);
            beams.collectAt?.(`bus:${id}`, point, forward, eye ?? point);
          }
          continue;
        }
        let visual = live.get(id);
        if (!visual) {
          visual = createVehicleVisual(item.kind, item.line, quality, models);
          root.add(visual.root);
          live.set(id, visual);
        }
        visual.set(item.kind === 'train' ? item.poses : item.pose, item.state);
      }
      for (const [id, visual] of live) if (!seen.has(id)) { visual.dispose(); live.delete(id); }
      for (const id of [...levels.keys()]) if (!seen.has(id)) { fleet.remove(id); levels.delete(id); }
      fleet.update(dt);
    },
    dispose() { for (const visual of live.values()) visual.dispose(); live.clear(); fleet.dispose(); root.removeFromParent(); },
  };
}
