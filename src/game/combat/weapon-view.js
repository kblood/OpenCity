import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createWeaponModels } from '../../vendor/extensions/weapons/index.js';
import { SOCKET_NAMES } from '../../vendor/extensions/weapon-pose/index.js';
import { INDEX } from './arsenal.js';
import { VIEW_SOCKETS } from './weapon-pose.js';

const UP = new THREE.Vector3(0, 1, 0);
const LASER_REACH = 60;
const part = ([x, y, z, width, height, length]) =>
  new THREE.BoxGeometry(width, height, length).translate(x, y, z);

// Original desktop silhouettes, in the weapon frame (+Y up, -Z muzzle, +X right). `end` is the muzzle.
const MODELS = [
  { name: 'Kestrel Service', end: [0, 0.05, -0.232], pieces: [
    [0, 0.043, -0.085, 0.060, 0.056, 0.28],
    [0, -0.028, 0.016, 0.052, 0.13, 0.091],
    [0, 0.075, -0.176, 0.022, 0.019, 0.041],
  ] },
  // The stock sits on the bore line and a raised reflex sight carries the sight line 9.5 cm above the butt pad, as on
  // a real carbine: a cheek weld then needs no more neck than a person has (W1 notes section 3.6).
  { name: 'Tern Compact Carbine', end: [0, 0.05, -0.546], pieces: [
    [0, 0.048, -0.13, 0.075, 0.071, 0.43],
    [0, 0.05, -0.42, 0.036, 0.033, 0.24],
    [0, 0.055, 0.18, 0.06, 0.075, 0.27],
    [0, -0.043, 0.012, 0.049, 0.135, 0.076],
    [0, -0.038, -0.193, 0.045, 0.152, 0.105],
    [0, 0.091, -0.13, 0.03, 0.015, 0.3],
    [0, 0.114, -0.04, 0.02, 0.03, 0.04],
    // the sight is an open tube, so the first-person eye looks through it
    [0, 0.1695, -0.04, 0.036, 0.005, 0.1],
    [0, 0.1305, -0.04, 0.036, 0.005, 0.1],
    [-0.0155, 0.15, -0.04, 0.005, 0.044, 0.1],
    [0.0155, 0.15, -0.04, 0.005, 0.044, 0.1],
  ] },
];

/** Merged box geometry of view weapon `index` (0 Kestrel, 1 Tern), weapon frame. The caller owns and disposes it. */
export function weaponGeometry(index) {
  const geometries = MODELS[index].pieces.map(part);
  const geometry = mergeGeometries(geometries);
  for (const piece of geometries) piece.dispose();
  return geometry;
}

// Stand-ins while a weapon's GLB is not loaded: W1's boxes for Kestrel and Tern (weapon frame, VIEW_SOCKETS), a generic
// box in the class's size for the rest (built around the grip, so its grip socket is the origin).
const LEGACY = { kestrel: 0, tern: 1 };
function standIn(weapon) {
  if (weapon.id in LEGACY) {
    const { pieces, end } = MODELS[LEGACY[weapon.id]];
    return { pieces, end, sockets: VIEW_SOCKETS[weapon.id] };
  }
  const { length, height, width = 0.04 } = weapon.dimensions;
  if (weapon.firearm) {
    const forward = length * 0.78;
    return { pieces: [[0, 0.045, 0.12 - length / 2 - 0.03, width, Math.min(0.075, height * 0.4), length],
      [0, -0.035, 0.012, width * 0.85, 0.12, 0.06]], end: [0, 0.05, -forward],
    sockets: { attach_grip_primary: [0, 0, 0], attach_muzzle: [0, 0.05, -forward] } };
  }
  return { pieces: [[0, 0, 0.08 - length / 2, Math.max(0.02, Math.min(width, 0.05)), Math.min(height, 0.06), length]],
    end: [0, 0, 0.08 - length], sockets: { attach_grip_primary: [0, 0, 0], attach_contact_tip: [0, 0, 0.08 - length] } };
}

/**
 * The held weapon. Library GLBs (GameSystems weapons, W2) with their mounted attachments and finish, or the box stand-in
 * until a model is built. Each model hangs in the weapon frame (GLB origin, W1 axes). W1's weapon-pose layer places that
 * frame with `placeTransform()`; `place()` is the fallback for melee weapons, grenades and `?w1=off`: the grip socket at
 * `grip`, -Z toward `aim`, +Y kept up. The muzzle, sights and every attach_* socket follow the mounted parts (a
 * suppressor moves the muzzle), so the shot, the flash and the pose descriptors (`sockets()`) read them from here. The
 * flashlight is one SpotLight that exists for the whole session on HIGH and MEDIUM (constant light count,
 * docs/A7_GRAPHICS_NOTES.md); off means intensity 0.
 */
export function createWeaponView(scene, { baseURL = '', compile = null, fetchJSON = url => fetch(url).then(r => r.ok ? r.json() : null) } = {}) {
  const root = new THREE.Group();
  root.name = 'Selected weapon';
  scene.add(root);
  const standInMaterial = new THREE.MeshStandardMaterial({ color: '#22292e', roughness: 0.53, metalness: 0.34 });
  const loader = new GLTFLoader();
  const models = createWeaponModels({ THREE, index: INDEX, load: url => loader.loadAsync(url), baseURL });
  const entries = new Map();
  let manifest = null, attachmentsReady = false, warmGroup = null, current = null;

  // A bounded flash and tracer adapted from Nightfall's transient weapon effects.
  const flashGeometry = new THREE.IcosahedronGeometry(1, 0);
  const flashMaterial = new THREE.MeshBasicMaterial({ color: '#ffcb82', toneMapped: false });
  const flash = new THREE.Mesh(flashGeometry, flashMaterial);
  const tracerGeometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  const tracerMaterial = new THREE.LineBasicMaterial({ color: '#f9ce8c', transparent: true, opacity: 0.66 });
  const tracer = new THREE.Line(tracerGeometry, tracerMaterial);
  tracer.frustumCulled = false;
  flash.visible = tracer.visible = false;
  // Laser: a thin additive beam to the first hit and a dot on it.
  const laserMaterial = new THREE.MeshBasicMaterial({ color: '#ff2a1e', transparent: true, opacity: 0.42,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const beamGeometry = new THREE.CylinderGeometry(0.0011, 0.0011, 1, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.5);
  const beam = new THREE.Mesh(beamGeometry, laserMaterial);
  const dotMaterial = new THREE.MeshBasicMaterial({ color: '#ff3b2f', toneMapped: false, depthWrite: false, transparent: true });
  const dotGeometry = new THREE.SphereGeometry(0.011, 8, 6);
  const dot = new THREE.Mesh(dotGeometry, dotMaterial);
  beam.frustumCulled = dot.frustumCulled = false;
  beam.visible = dot.visible = false;
  beam.name = 'Weapon laser';
  dot.name = 'Weapon laser dot';
  scene.add(flash, tracer, beam, dot);
  let spot = null;

  const muzzle = new THREE.Vector3();
  const bore = new THREE.Vector3();
  const matrix = new THREE.Matrix4();
  const emitter = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const reach = new THREE.Vector3();
  let expires = 0;
  let flashUntil = 0;

  async function loadManifest() {
    manifest ??= await Promise.resolve(fetchJSON(baseURL + 'validation.json')).catch(() => null) ??
      { assets: {}, attachments: {} };
    return manifest;
  }
  const built = id => Boolean(manifest?.assets?.[id]);

  function entry(id) {
    let value = entries.get(id);
    if (value) return value;
    const weapon = INDEX.weapon(id);
    const holder = new THREE.Group();
    holder.name = weapon.name;
    holder.visible = false;
    root.add(holder);
    const { pieces, end, sockets } = standIn(weapon);
    const geometries = pieces.map(part);
    const mesh = new THREE.Mesh(mergeGeometries(geometries), standInMaterial);
    for (const piece of geometries) piece.dispose();
    mesh.name = `${weapon.name} stand-in`;
    holder.add(mesh);
    value = { id, holder, standIn: mesh, end: new THREE.Vector3().fromArray(end), sockets,
      grip: new THREE.Vector3().fromArray(sockets.attach_grip_primary ?? [0, 0, 0]), instance: null, build: {}, finish: 'factory',
      stretch: 1, revision: 0 };
    entries.set(id, value);
    return value;
  }

  function applyBuild(value) {
    const { instance } = value;
    value.revision++;
    if (!instance) return;
    const usable = Object.fromEntries(Object.entries(value.build)
      .filter(([slot, part]) => slot === 'mag' || (attachmentsReady && models.hasAttachment(part))));
    instance.configure(usable, value.finish);
    instance.setMagazineStretch(value.stretch);
  }

  /** Show weapon `id` alone; muzzle to world space. The caller has set root's transform. */
  function show(value) {
    for (const other of entries.values()) other.holder.visible = other === value;
    root.updateMatrixWorld(true);
    const node = value.instance?.muzzleNode();
    if (node) node.getWorldPosition(muzzle);
    else muzzle.copy(value.end).applyMatrix4(root.matrixWorld);
  }

  const api = {
    muzzle,
    models,
    /** Load the GLBs of these weapons (plus the attachment library) and swap their stand-ins for the models. */
    async prepare(ids) {
      await loadManifest();
      const ready = ids.filter(built);
      const withAttachments = !attachmentsReady && Object.keys(manifest.attachments ?? {}).length > 0;
      if (ready.length || withAttachments) await models.prepare(ready, { lods: [0], withAttachments });
      if (withAttachments) attachmentsReady = true;
      const fresh = [];
      for (const id of ids) {
        const value = entry(id);
        if (value.instance || !built(id)) continue;
        const instance = await models.instance(id);
        value.grip.copy(instance.socketPosition('grip_primary') ?? value.grip.set(0, 0, 0));
        value.holder.add(instance.root);
        value.standIn.visible = false;
        value.instance = instance;
        applyBuild(value);
        fresh.push(instance.root);
      }
      // Later activations (a tier change) warm what is loaded now, not what was loaded at the first one.
      if (warmGroup && (fresh.length || withAttachments)) await api.prepareWarm();
      if (compile) for (const object of fresh) await compile(object);
    },
    /** Mounted attachments ({ slot: id }), finish and magazine stretch of a weapon, as the arsenal resolves them. */
    configure(id, build, finish = 'factory', stretch = 1) {
      const value = entry(id);
      Object.assign(value, { build: { ...build }, finish, stretch });
      applyBuild(value);
    },
    /** The library instance of a weapon (sockets, parts), or null while it is a stand-in. */
    instance: id => entries.get(id)?.instance ?? null,
    /** Changes whenever the sockets of `id` may have moved (model loaded, parts mounted): the pose descriptor's key. */
    revision: id => entry(id).revision,
    /**
     * Socket table of `id` for weaponDescriptor (W1): every attach_* the pose layer reads, in the weapon frame, with the
     * mounted parts' sockets winning (an optic's sight line, a vertical grip's support hand). Positions only: the
     * library sockets carry no hand rotation, so the class hand frames apply.
     */
    sockets(id) {
      const value = entry(id);
      if (!value.instance) return { ...value.sockets };
      const table = {};
      for (const name of Object.values(SOCKET_NAMES)) {
        const at = value.instance.socketPosition(name.slice('attach_'.length));
        if (at) table[name] = at.toArray();
      }
      return table;
    },
    get current() { return current; },
    place(id, grip, aim, drawn) {
      root.visible = drawn && id !== null;
      current = root.visible ? id : null;
      if (!root.visible) return;
      const value = entry(id);
      // -Z toward the aim point with +Y up (no roll), then shift so the grip socket sits on the hand.
      matrix.lookAt(grip, aim, UP);
      root.quaternion.setFromRotationMatrix(matrix);
      root.position.copy(value.grip).applyQuaternion(root.quaternion).negate().add(grip);
      show(value);
    },
    /** W1: place the weapon frame of `id` at a world transform (the weapon-pose layer: hand, holster or draw path). */
    placeTransform(id, position, quaternion, drawn) {
      root.visible = drawn && id !== null;
      current = root.visible ? id : null;
      if (!root.visible) return;
      root.position.copy(position);
      root.quaternion.copy(quaternion);
      show(entry(id));
    },
    /**
     * Laser and flashlight of the side attachment. `device` is the profile's light block ({ kind: 'laser' |
     * 'flashlight' | 'combo', ... }) or null; `trace(from, to)` returns the first hit or null.
     */
    devices(device, on, trace) {
      const value = current && entries.get(current);
      const laser = Boolean(on && value && device && (device.kind === 'laser' || device.kind === 'combo'));
      const light = Boolean(on && value && device && (device.kind === 'flashlight' || device.kind === 'combo'));
      if (laser || light) {
        const node = value.instance?.emitterNode();
        if (node) node.getWorldPosition(emitter);
        else emitter.copy(value.end).applyMatrix4(root.matrixWorld);
        forward.set(0, 0, -1).applyQuaternion(root.quaternion);
      }
      beam.visible = dot.visible = laser;
      if (laser) {
        reach.copy(emitter).addScaledVector(forward, LASER_REACH);
        const hit = trace?.(emitter, reach);
        const distance = hit ? emitter.distanceTo(reach.fromArray(hit.point ?? hit)) : LASER_REACH;
        beam.position.copy(emitter);
        beam.quaternion.copy(root.quaternion);
        beam.scale.set(1, 1, Math.max(0.05, distance));
        dot.visible = Boolean(hit);
        if (hit) dot.position.copy(reach);
        laserMaterial.color.set(device.laserColor ?? device.color ?? '#ff2a1e');
      }
      if (spot) {
        spot.intensity = light ? device.intensity ?? 32 : 0;
        if (light) {
          spot.position.copy(emitter);
          spot.target.position.copy(emitter).add(forward);
          spot.target.updateMatrixWorld();
          spot.angle = device.angle ?? 0.36;
          spot.penumbra = device.penumbra ?? 0.45;
          spot.distance = device.range ?? 30;
          spot.color.set(device.color ?? '#fff4e0');
        }
      }
      return laser || light;
    },
    /** One SpotLight for the whole session on tiers that light it; null removes it (a tier change recompiles anyway). */
    setFlashlight(enabled) {
      if (enabled && !spot) {
        spot = new THREE.SpotLight('#fff4e0', 0, 30, 0.36, 0.45, 2);
        spot.name = 'Weapon light';
        spot.castShadow = false;
        scene.add(spot, spot.target);
      } else if (!enabled && spot) {
        spot.removeFromParent();
        spot.target.removeFromParent();
        spot.dispose();
        spot = null;
      }
    },
    shot(start, end, profile, now, blocked, showTracer) {
      if (blocked) return;
      flash.position.copy(start);
      flash.scale.setScalar(0.046 * profile.flashEnergy);
      flash.visible = profile.flashEnergy > 0.4;
      flashUntil = now + profile.flash;
      const positions = tracerGeometry.attributes.position;
      const tail = bore.subVectors(end, start);
      tail.setLength(Math.min(tail.length(), 4));
      tail.add(start);
      positions.setXYZ(0, start.x, start.y, start.z);
      positions.setXYZ(1, tail.x, tail.y, tail.z);
      positions.needsUpdate = true;
      tracer.visible = showTracer;
      expires = now + 0.085;
    },
    tick(now) {
      const changed = flash.visible || tracer.visible;
      if (now >= flashUntil) flash.visible = false;
      if (now >= expires) tracer.visible = false;
      return changed;
    },
    get active() { return flash.visible || tracer.visible; },
    /** Everything the view can draw (models, attachments, finish variants, laser and flash) for the activation warm-up. */
    async prepareWarm() {
      for (const node of warmGroup?.children ?? []) node.userData.dispose?.();
      warmGroup = new THREE.Group();
      warmGroup.name = 'Weapon view warm-up';
      if (attachmentsReady || entries.size) warmGroup.add(await models.warmRoot());
      for (const value of entries.values()) if (!value.instance) warmGroup.add(value.standIn.clone());
      for (const mesh of [beam, dot, flash]) {
        const copy = mesh.clone();
        copy.visible = true;
        warmGroup.add(copy);
      }
      return warmGroup;
    },
    warm(draw) {
      if (warmGroup) draw(warmGroup);
    },
    stats: () => ({ ...models.stats(), entries: entries.size, models: [...entries.values()].filter(value => value.instance).length,
      held: current, flashlight: Boolean(spot), laser: beam.visible }),
    dispose() {
      root.removeFromParent();
      flash.removeFromParent();
      tracer.removeFromParent();
      beam.removeFromParent();
      dot.removeFromParent();
      api.setFlashlight(false);
      for (const value of entries.values()) {
        value.standIn.geometry.dispose();
        value.instance?.dispose();
      }
      for (const node of warmGroup?.children ?? []) node.userData.dispose?.();
      models.dispose();
      standInMaterial.dispose();
      flashGeometry.dispose();
      flashMaterial.dispose();
      tracerGeometry.dispose();
      tracerMaterial.dispose();
      beamGeometry.dispose();
      laserMaterial.dispose();
      dotGeometry.dispose();
      dotMaterial.dispose();
    },
  };
  return api;
}
