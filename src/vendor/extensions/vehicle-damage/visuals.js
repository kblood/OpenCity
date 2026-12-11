import { createCrackedGlassMap, projectGlassUV } from './glass.js';
import { DAMAGE_BUDGETS, partDamage } from './deformation.js';
import { createCrumple } from './crumple.js';

const MODE_RANK = { null: 0, open: 1, cracked: 1, detached: 2 };
const strongerMode = (a, b) => (MODE_RANK[b] ?? 0) > (MODE_RANK[a] ?? 0) ? b : a;
// Crush (m) that pops a part open or tears it off. Hinged-on-a-vertical-axis parts (doors, mirrors) jam rather than swing open, so
// they need a much deeper crush; a part whose rig says it never detaches keeps that.
export function crushMode(part, crush) {
  if (!(crush > 0)) return null;
  const vertical = Math.abs(part.axis?.[1] ?? 0) > 0.5;
  const limits = part.kind === 'glass' ? [0.035, 0.17] : part.kind === 'light' ? [Infinity, 0.12]
    : vertical ? [0.36, Infinity] : [0.08, 0.3];
  const [open, detach] = [part.crushOpen ?? limits[0], part.detach === Infinity ? Infinity : part.crushDetach ?? limits[1]];
  if (crush >= detach) return 'detached';
  if (crush >= open) return part.kind === 'glass' ? 'cracked' : 'open';
  return null;
}

export function createDamageDebris({ scene, physics, group, mask, capacity = 24 }) {
  const slots = [];
  let active = 0;
  function release(slot) {
    if (slot.body && !physics.suspendBody?.(slot.body)) {
      physics.remove(slot.body);
      slot.body = null;
    }
    scene.remove(slot.mesh);
    slot.mesh.traverse(node => {
      if (!node.isMesh) return;
      node.geometry.dispose();
      for (const material of [node.material].flat()) material.dispose();
    });
    slot.mesh = null;
    active--;
  }
  return {
    burst(mesh, limit, velocity = [0, 1.8, 0]) {
      if (!limit || active >= Math.min(capacity, limit)) return false;
      const slot = slots.find(slot => !slot.mesh) ?? {};
      if (!slots.includes(slot)) slots.push(slot);
      const pose = { position: mesh.position.toArray(), quaternion: mesh.quaternion.toArray() };
      const spin = [1, 2, -1];
      if (physics && (!slot.body || !physics.resumeBody?.(slot.body, pose, velocity, spin))) {
        if (slot.body) physics.remove(slot.body);
        slot.body = physics.addBody({ type: 'box', size: [0.23, 0.12, 0.24] }, 1, pose,
          { group, mask, contacts: false, velocity, spin, sleepTimeLimit: 0.6 });
      }
      slot.mesh = mesh;
      active++;
      slot.life = 5;
      scene.add(mesh);
      return true;
    },
    step(dt) {
      if (!active) return;
      for (const slot of slots) {
        if (!slot.mesh) continue;
        slot.life -= dt;
        if (slot.life <= 0) { release(slot); continue; }
        if (!slot.body) continue;
        const { position, quaternion } = physics.pose(slot.body);
        slot.mesh.position.fromArray(position);
        slot.mesh.quaternion.fromArray(quaternion);
      }
    },
    get active() { return active; },
    clear() { for (const slot of slots) if (slot.mesh) release(slot); },
    dispose() {
      for (const slot of slots) {
        if (slot.mesh) release(slot);
        if (slot.body) physics.remove(slot.body);
      }
      slots.length = 0;
    },
  };
}

// Any vehicle root works: the crumple deformer finds the body, glass and lamp meshes itself (see crumple.js). `rig` is optional and
// only adds behaviour: named parts that pop open, sag, crack or fall off (`rig.parts`), extra wheel nodes to keep rigid
// (`rig.wheels`), a per-vehicle crumple curve (`rig.dent`). `dent` overrides the curve per call. Parts react to the zone damage the
// physics reports and to how far the metal around them was crushed, whichever is worse.
export function createDamageVisual({ THREE, root, rig = {}, quality = 'HIGH', debris, emit = () => {}, dent: dentOptions, wheels, scratches }) {
  const budget = DAMAGE_BUDGETS[quality] ?? DAMAGE_BUDGETS.MEDIUM;
  const materials = new Set(), originals = new Map(), parts = new Map();
  const projectedGlass = new Map(), painted = new Set();
  let wrecked = false, crackMap;
  const pivot = new THREE.Vector3(), direction = new THREE.Vector3();
  // Scratch strokes live in an object-space mask that the paint samples (scratch-gpu.js); nothing is allocated until the first one.
  const skin = scratches?.attach(root, { quality, wheels: [...(rig.wheels ?? []), ...(wheels ?? [])] });
  const crumple = createCrumple({ THREE, root, quality, wheels: [...(rig.wheels ?? []), ...(wheels ?? [])], curve: { ...rig.dent, ...dentOptions },
    onBreak(node, kind, hit) {
      if (painted.has(node)) return;
      painted.add(node);
      if (kind === 'glass') paint(node, '#b7c8cb', true, { kind, ...hit });
      else paint(node, '#262626', false, { kind, ...hit });
      emit(kind === 'glass' ? 'damage:glass' : 'damage:lamp', { part: node.name, state: kind === 'glass' ? 'cracked' : 'broken', auto: true });
    } });
  // Part centres in the model frame, for the crush each part went through.
  const centres = new Map();
  function centreOf(node) {
    if (!centres.has(node)) {
      root.updateWorldMatrix(true, true);
      const box = new THREE.Box3().setFromObject(node);
      centres.set(node, box.isEmpty() ? null : box.getCenter(new THREE.Vector3()).applyMatrix4(root.matrixWorld.clone().invert()).toArray());
    }
    return centres.get(node);
  }

  // A crush as one call (`dent`), or as jobs of about one struck mesh each (`dentJobs`) for a host that is short of frame time:
  // cloning and crushing a detailed body costs milliseconds per mesh. The jobs read the car's pose when they run, so they land in
  // the right place on a moving vehicle however many frames later that is.
  function dent(detail) {
    if (!detail?.localPoint) return null;
    return crumple.hit(detail);
  }

  function dentJobs(detail) {
    if (!detail?.localPoint) return [];
    return crumple.hitJobs(detail);
  }

  // `hit` ({ kind: 'glass' | 'lamp' | 'wreck', point (model frame), depth }) lets a material layer draw the change itself: a skin
  // whose `paintPart(mesh, { color, crack, ...hit })` returns true (vehicle-materials glass: a crack as uniforms, no new program)
  // takes that mesh, and the default tint below handles the rest.
  function paint(node, color, crack = false, hit = {}) {
    node.traverse(mesh => {
      if (!mesh.isMesh) return;
      if (!originals.has(mesh)) originals.set(mesh, mesh.material);
      if (skin?.paintPart?.(mesh, { color, crack, ...hit })) return;
      if (crack && !mesh.geometry.attributes.uv) {
        projectedGlass.set(mesh, mesh.geometry);
        mesh.geometry = mesh.geometry.clone();
        projectGlassUV(THREE, mesh.geometry);
      }
      const tint = material => {
        const copy = material.clone();
        skin?.inherit(copy, material);
        copy.color?.set(color);
        copy.emissive?.set(0);
        if (crack) {
          copy.roughness = 0.94;
          copy.opacity = 0.72;
          if (mesh.geometry.attributes.uv) {
            crackMap ??= createCrackedGlassMap(THREE);
            copy.map = crackMap;
            copy.transparent = true;
            copy.depthWrite = false;
          }
        }
        materials.add(copy);
        return copy;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(tint) : tint(mesh.material);
    });
  }

  function sync(detail, zones, effects = false, tires = {}, { deform = true } = {}) {
    if (effects && deform) dent(detail);
    for (const part of rig.parts ?? []) {
      const node = root.getObjectByName(part.node);
      if (!node) continue;
      const amount = Math.max(...[part.zone].flat().map(zone => zones[zone] ?? 0));
      const centre = !part.wheel && crumple.dents.length ? centreOf(node) : null;
      const mode = part.wheel ? (detail.wheel === part.wheel || tires[part.wheel]?.state === 'detached' ? 'detached' : null)
        : strongerMode(partDamage(part, amount), centre ? crushMode(part, crumple.crushAt(centre)) : null);
      if (!mode) continue;
      const previous = parts.get(part);
      if (previous?.mode === 'detached') continue;
      const base = previous?.base ?? node.quaternion.clone();
      parts.set(part, { mode, base, node });
      if (mode === 'open' && part.axis) {
        node.quaternion.copy(base).multiply(new THREE.Quaternion().setFromAxisAngle(
          direction.fromArray(part.axis).normalize(), part.angle ?? 0.65));
      } else if (mode === 'cracked' && previous?.mode !== mode) {
        if (!painted.has(node)) paint(node, part.crackedColor ?? '#b7c8cb', true, { kind: 'glass', point: detail?.localPoint, depth: amount * 0.12 });
        painted.add(node);
      } else if (mode === 'detached') {
        if (effects && debris && part.kind !== 'light') {
          node.updateWorldMatrix(true, false);
          if (part.kind === 'glass') {
            new THREE.Box3().setFromObject(node).getCenter(pivot);
            for (let i = 0; i < Math.min(7, budget.debris); i++) {
              const shard = new THREE.Mesh(new THREE.TetrahedronGeometry(0.07 + (i % 3) * 0.02),
                new THREE.MeshStandardMaterial({ color: '#b7d5df', transparent: true, opacity: 0.7 }));
              shard.position.copy(pivot);
              if (!debris.burst(shard, budget.debris, [Math.cos(i * 2.4) * 2, 1 + i * 0.24, Math.sin(i * 2.4) * 2])) {
                shard.geometry.dispose();
                shard.material.dispose();
                break;
              }
            }
          } else {
            const fragment = node.clone(true);
            fragment.traverse(mesh => {
              if (!mesh.isMesh) return;
              mesh.geometry = mesh.geometry.clone();
              mesh.material = Array.isArray(mesh.material) ? mesh.material.map(m => m.clone()) : mesh.material.clone();
            });
            node.matrixWorld.decompose(fragment.position, fragment.quaternion, fragment.scale);
            let velocity;
            if (part.wheel) {
              root.getWorldPosition(pivot);
              direction.copy(fragment.position).sub(pivot).setY(0).normalize();
              velocity = [direction.x * 3, 1.8, direction.z * 3];
            }
            if (!debris.burst(fragment, budget.debris, velocity)) fragment.traverse(mesh => {
              if (!mesh.isMesh) return;
              mesh.geometry.dispose();
              for (const material of [mesh.material].flat()) material.dispose();
            });
          }
        }
        node.visible = false;
      }
      if (!effects || previous?.mode === mode) continue;
      const event = { ...detail, part: part.node, wheel: part.wheel, state: mode };
      if (part.kind === 'glass') emit('damage:glass', event);
      if (mode === 'detached') emit('damage:part-detached', event);
    }
    if (detail.health === 0 && !wrecked) {
      wrecked = true;
      paint(root, '#282726', false, { kind: 'wreck' });
    }
  }

  return {
    apply: sync,
    dent,
    dentJobs,
    get crumple() { return crumple; },
    get scratch() { return skin; },
    get stats() {
      const { dentedMeshes, ...crush } = crumple.stats;
      return { dentedMeshes, crumple: crush, parts: Object.fromEntries([...parts].map(([part, record]) => [part.node, record.mode])) };
    },
    enforce() {
      skin?.tick();
      for (const { mode, base, node } of parts.values()) {
        if (mode === 'detached') node.visible = false;
      }
      for (const [part, { mode, base, node }] of parts) {
        if (mode === 'open' && part.axis) node.quaternion.copy(base).multiply(
          new THREE.Quaternion().setFromAxisAngle(direction.fromArray(part.axis).normalize(), part.angle ?? 0.65));
      }
    },
    dispose() {
      for (const [mesh, original] of projectedGlass) {
        mesh.geometry.dispose();
        mesh.geometry = original;
      }
      projectedGlass.clear();
      crumple.dispose();
      // A scratched car's meshes may hold the scratch clones as their "originals": put the real materials back.
      const restore = skin ? new Map([...originals].map(([mesh, material]) => [mesh, skin.original(material)])) : originals;
      skin?.dispose();
      for (const [mesh, material] of restore) mesh.material = material;
      for (const { node, base, mode } of parts.values()) {
        node.quaternion.copy(base);
        if (mode === 'detached') node.visible = true;
      }
      originals.clear();
      painted.clear();
      centres.clear();
      crackMap?.dispose();
      crackMap = null;
      for (const material of materials) material.dispose();
      materials.clear();
      parts.clear();
    },
  };
}

// The two-line way to make any vehicle model crumple:
//   const damage = attachVehicleDamage(carRoot, { THREE, mass: 1400, quality: 'HIGH' });
//   physics.onContact(c => c.a === carBody && damage.hit({ point: c.point, normal: c.normal, impulse: c.impulse }));
// `point` and `normal` are world space, the normal pointing out of this car towards what it hit. Severity is the car's delta-v: give
// `deltaV` (m/s), or `impulse` (N s, divided by `mass`), or the closing `speed` (m/s, half of it is used, a hit on an equal mass).
// Model-frame `localPoint`/`localNormal` are used as they are. Contacts of one crash should share a `crash` id so they deepen one
// dent instead of stacking; without one every call is its own crash. Named parts and glass panes are optional (`rig`, see above).
export function attachVehicleDamage(root, { THREE, mass = 1400, quality = 'HIGH', rig, wheels, debris, emit, dent } = {}) {
  if (!THREE) throw new TypeError('attachVehicleDamage needs THREE');
  const visual = createDamageVisual({ THREE, root, rig, quality, debris, emit, dent, wheels });
  const inverse = new THREE.Matrix4(), p = new THREE.Vector3(), n = new THREE.Vector3();
  let serial = 0;
  return {
    visual,
    hit({ point, normal, deltaV, impulse, speed, damage, crash, localPoint, localNormal } = {}) {
      root.updateWorldMatrix(true, false);
      inverse.copy(root.matrixWorld).invert();
      const at = localPoint ?? (point && p.fromArray(point).applyMatrix4(inverse).toArray());
      const out = localNormal ?? (normal && n.fromArray(normal).transformDirection(inverse).toArray());
      const dv = deltaV ?? (impulse !== undefined ? impulse / mass : speed !== undefined ? speed * 0.5 : undefined);
      return visual.dent({ localPoint: at, localNormal: out, deltaV: dv, damage, crash: crash ?? `hit-${++serial}` });
    },
    get stats() { return visual.stats; },
    reset() { visual.crumple.reset(); },
    dispose() { visual.dispose(); },
  };
}
