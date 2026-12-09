// Draws the street furniture: one single-draw InstancedMesh per kind (hidden by id when a prop is smashed, through the static-instances
// extension), a small pool of loose meshes for the pieces that fly or lie in the road, hydrant stubs, and the hydrant jets.
import * as THREE from 'three';
import { createStaticInstances } from '../../vendor/extensions/static-instances/index.js';
import { KIND_LEVEL } from './layout.js';

const RANK = { MINIMAL: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };
const JET = {
  // particles per jet, live jets at once, metres from the camera inside which a jet is simulated and drawn
  MINIMAL: { particles: 0, jets: 0, range: 0 }, LOW: { particles: 20, jets: 2, range: 55 },
  MEDIUM: { particles: 36, jets: 4, range: 75 }, HIGH: { particles: 56, jets: 6, range: 95 },
};
const STUBS = 24;
const FADE = 4;           // s over which a jet dies down at the end
const RISE = 7.2, GRAVITY = 9.8;
const hash = n => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

export function createPropsView({ parent, props, kit, lamps, tier = 'MEDIUM' }) {
  const group = new THREE.Group();
  group.name = 'Street props';
  group.matrixAutoUpdate = group.matrixWorldAutoUpdate = false;
  parent.add(group);
  const batches = new Map();
  const byKind = new Map();
  for (const prop of props) {
    if (prop.kind === 'lamp') continue;
    if (!byKind.has(prop.kind)) byKind.set(prop.kind, []);
    byKind.get(prop.kind).push(prop);
  }
  const transform = new THREE.Object3D();
  for (const [kind, list] of byKind) {
    const kindGroup = new THREE.Group();
    kindGroup.name = `Street props ${kind}`;
    kindGroup.matrixAutoUpdate = kindGroup.matrixWorldAutoUpdate = false;
    group.add(kindGroup);
    const instances = list.map(prop => {
      transform.position.set(prop.x, prop.y, prop.z);
      transform.rotation.set(0, prop.yaw, 0);
      transform.updateMatrix();
      return { id: prop.id, matrix: transform.matrix.clone(), level: KIND_LEVEL[kind] };
    });
    const batch = createStaticInstances({ THREE, parent: kindGroup, geometry: kit.geometries[kind], material: kit.material, instances,
      cellSize: Infinity, levelCount: 4 });
    kindGroup.traverse(object => { if (object.isInstancedMesh) object.matrixAutoUpdate = object.matrixWorldAutoUpdate = false; });
    batches.set(kind, batch);
  }

  // Loose pieces (a pool per kind, built on first use) and the hydrant stubs.
  const debris = new THREE.Group();
  debris.name = 'Street debris';
  group.add(debris);
  const free = new Map(), live = new Map();
  const acquire = (kind, geometry) => {
    const pool = free.get(kind) ?? free.set(kind, []).get(kind);
    const mesh = pool.pop() ?? new THREE.Mesh(geometry, kit.material);
    mesh.frustumCulled = true;
    debris.add(mesh);
    return mesh;
  };
  const release = (kind, mesh) => { mesh.removeFromParent(); (free.get(kind) ?? free.set(kind, []).get(kind)).push(mesh); };
  const stubs = new Map();   // prop id -> mesh, oldest first
  const jets = new Map();    // prop id -> { x, y, z, born, life }
  let time = 0, level = RANK[tier] ?? 2, jetConfig = JET[tier] ?? JET.MEDIUM;

  const jetGeometry = new THREE.BufferGeometry();
  const capacity = JET.HIGH.particles * JET.HIGH.jets;
  const jetPositions = new Float32Array(capacity * 3);
  jetGeometry.setAttribute('position', new THREE.BufferAttribute(jetPositions, 3));
  jetGeometry.setDrawRange(0, 0);
  // A soft round droplet sprite (a 16x16 alpha ramp), so the spray reads as water and not as white cubes.
  const drop = new Uint8Array(16 * 16 * 4);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const d = Math.hypot(x - 7.5, y - 7.5) / 7.5, a = Math.max(0, 1 - d * d), i = (y * 16 + x) * 4;
    drop[i] = 255; drop[i + 1] = 255; drop[i + 2] = 255; drop[i + 3] = Math.round(a * 255);
  }
  const dropMap = new THREE.DataTexture(drop, 16, 16);
  dropMap.magFilter = dropMap.minFilter = THREE.LinearFilter;
  dropMap.needsUpdate = true;
  const jetMaterial = new THREE.PointsMaterial({ color: '#bfe0f5', size: 0.3, sizeAttenuation: true, transparent: true, opacity: 0.8,
    depthWrite: false, map: dropMap });
  const jetPoints = new THREE.Points(jetGeometry, jetMaterial);
  jetPoints.name = 'Hydrant jets';
  jetPoints.frustumCulled = false;
  jetPoints.visible = false;
  group.add(jetPoints);

  const hide = prop => {
    if (prop.kind === 'lamp') lamps?.out(prop.id);
    else batches.get(prop.kind)?.hide(prop.id);
  };
  const show = prop => {
    if (prop.kind === 'lamp') lamps?.restore(prop.id);
    else batches.get(prop.kind)?.show(prop.id);
  };
  function putStub(prop) {
    if (stubs.has(prop.id)) return;
    if (stubs.size >= STUBS) {
      const [oldest, mesh] = stubs.entries().next().value;
      stubs.delete(oldest);
      release('hydrantStub', mesh);
    }
    const mesh = acquire('hydrantStub', kit.geometries.hydrantStub);
    mesh.position.set(prop.x, prop.y, prop.z);
    mesh.rotation.set(0, prop.yaw, 0);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    stubs.set(prop.id, mesh);
  }
  function dropStub(id) {
    const mesh = stubs.get(id);
    if (mesh) { stubs.delete(id); release('hydrantStub', mesh); }
  }

  function refreshJets(cameraX, cameraZ) {
    let count = 0, active = 0;
    const { particles, jets: maxJets, range } = jetConfig;
    if (particles) {
      for (const [id, jet] of jets) {
        const age = time - jet.born, left = jet.life - age;
        if (left <= 0) { jets.delete(id); continue; }
        if (active >= maxJets || Math.hypot(jet.x - cameraX, jet.z - cameraZ) > range) continue;
        active++;
        const fade = Math.min(1, left / FADE);
        // A jet sheds its particles as it dies: the column shortens and thins, then stops.
        const n = Math.max(3, Math.round(particles * fade));
        const lifeSpan = 0.95 + 0.5 * fade;
        for (let i = 0; i < n; i++) {
          const seed = jet.seed + i * 1.37;
          const phase = (time * 1.1 / lifeSpan + i / n) % 1;
          const t = phase * lifeSpan;
          const angle = hash(seed) * Math.PI * 2, spread = (0.25 + hash(seed + 5) * 0.75) * (0.5 + 0.9 * fade);
          const lift = RISE * (0.8 + 0.3 * hash(seed + 9)) * (0.45 + 0.55 * fade);
          const o = count * 3;
          jetPositions[o] = jet.x + Math.cos(angle) * spread * t * 1.6;
          jetPositions[o + 1] = jet.y + 0.2 + lift * t - 0.5 * GRAVITY * t * t;
          jetPositions[o + 2] = jet.z + Math.sin(angle) * spread * t * 1.6;
          if (jetPositions[o + 1] < jet.y) jetPositions[o + 1] = jet.y + 0.02;
          count++;
        }
      }
    } else jets.clear();
    jetGeometry.setDrawRange(0, count);
    jetGeometry.attributes.position.needsUpdate = count > 0;
    jetPoints.visible = count > 0;
    return count;
  }

  return {
    group,
    get jets() { return jets.size; },
    get jetPointCount() { return jetGeometry.drawRange.count; },
    get looseMeshes() { return live.size; },
    // A detached loose piece and hydrant jet for the activation warm-up. Only the instanced kit was warmed before, so
    // the first prop a car knocked loose linked its program inside the frame (A7g).
    warmRoot() {
      const root = new THREE.Group();
      root.add(new THREE.Mesh(kit.loose.bin, kit.material));
      const jet = new THREE.Points(jetGeometry, jetMaterial);
      jet.frustumCulled = false;
      root.add(jet);
      return root;
    },
    get stubCount() { return stubs.size; },
    hidden(kind) { return kind === 'lamp' ? lamps?.outCount ?? 0 : batches.get(kind)?.hiddenCount ?? 0; },
    setTier(name) {
      level = RANK[name] ?? level;
      jetConfig = JET[name] ?? jetConfig;
      for (const batch of batches.values()) batch.setLevel(level);
    },
    /** Applies one smashables event to the pictures. */
    handle(name, detail, prop) {
      if (!prop) return;
      if (name === 'prop:smash') {
        hide(prop);
        if (prop.kind === 'hydrant') {
          putStub(prop);
          jets.set(prop.id, { x: prop.x, y: prop.y, z: prop.z, born: time, life: detail.jetSeconds ?? 25, seed: hash(prop.x * 3.1 + prop.z) * 100 });
        }
      } else if (name === 'prop:reset') {
        show(prop);
        dropStub(prop.id);
        jets.delete(prop.id);
      }
    },
    /** Moves the loose meshes to where their bodies are. `each(visit)` is the smashables' `eachLoose`. */
    sync(each) {
      const seen = new Set();
      each((prop, pose) => {
        const kind = prop.kind;
        const geometry = kit.loose[kind];
        if (!geometry) return;
        let mesh = live.get(prop.id);
        if (!mesh) { mesh = acquire(kind, geometry); mesh.userData.kind = kind; live.set(prop.id, mesh); mesh.matrixAutoUpdate = true; }
        mesh.position.set(...pose.position);
        mesh.quaternion.set(...pose.quaternion);
        seen.add(prop.id);
      });
      for (const [id, mesh] of live) {
        if (seen.has(id)) continue;
        live.delete(id);
        release(mesh.userData.kind, mesh);
      }
    },
    update(dt, cameraX, cameraZ) {
      time += dt;
      if (jets.size || jetGeometry.drawRange.count) refreshJets(cameraX, cameraZ);
    },
    /** True while any hydrant is still spraying (the frame loop keeps the jets and their sound alive). */
    jetEnds(id) { const jet = jets.get(id); return jet ? jet.born + jet.life - time : 0; },
    eachJet(visit) { for (const [id, jet] of jets) visit(id, jet, jet.born + jet.life - time); },
    reset() {
      for (const batch of batches.values()) batch.reset();
      lamps?.reset();
      for (const id of [...stubs.keys()]) dropStub(id);
      jets.clear();
    },
    dispose() {
      group.removeFromParent();
      group.traverse(object => { if (object.isInstancedMesh) object.dispose(); });
      jetGeometry.dispose();
      jetMaterial.dispose();
      dropMap.dispose();
    },
  };
}
