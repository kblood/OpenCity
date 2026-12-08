// Render adapter: weapon GLBs with socket-mounted attachments, finishes as shared material variants and magazine
// stretch for extended magazines. THREE and the GLB loader are injected, so this file never imports three.js (the
// extension stays engine-free and testable with a stub).
//
// Runtime cost rules (OpenCity A7): instances share geometry and materials with their template; a finish swaps material
// objects whose shader program already exists (same type and defines, different uniforms), so changing finishes or
// attachments never compiles a shader. warmRoot() returns one object holding every program a weapon can need, for the
// game's compileAsync warm-up.
//
// Sockets follow OpenCity docs/W1_WEAPON_ANIMATION_NOTES.md section 3: empty nodes named attach_<name> (grip_primary,
// grip_support, sight_rear, sight_front, muzzle, stock, magazine_well, magazine_insert, mechanism, holster, contact_*).
// W2 adds the mounting points attach_optic, attach_under, attach_side and attach_stock_mount. A mounted attachment may
// carry sockets with the weapon's own names (a suppressor's attach_muzzle, an optic's attach_sight_rear/front, a vertical
// grip's attach_grip_support, a stock's attach_stock, a light's attach_emit); socket() then answers with the
// attachment's, so W1's pose layer and the shot code follow the mounted parts without knowing about them.

const SOCKET_PREFIX = 'attach_';
/** Where each attachment slot mounts. A muzzle device threads on at the bore exit; magazines stretch part_magazine. */
export const SLOT_SOCKETS = Object.freeze({ optic: 'optic', muzzle: 'muzzle', under: 'under', side: 'side', stock: 'stock_mount', mag: null });
/** Weapon geometry a mounted part replaces: a stock swaps the fixed one, an optic folds the flip-up rear sight. */
const HIDDEN_BY = Object.freeze({ stock: ['part_stock'], optic: ['part_sight_folding'] });

function collectSockets(root) {
  const sockets = new Map();
  root.traverse(node => {
    if (node.name?.startsWith(SOCKET_PREFIX)) sockets.set(node.name.slice(SOCKET_PREFIX.length), node);
  });
  return sockets;
}

function findNode(root, name) {
  let found = null;
  root.traverse(node => { if (!found && node.name === name) found = node; });
  return found;
}

/**
 * @param THREE the three.js namespace
 * @param index indexCatalog(catalog)
 * @param load async url => gltf (anything with a `.scene` Object3D)
 * @param baseURL prefix for catalog model file names (for example '/weapon-assets/')
 * @param attachmentsFile the attachment library GLB holding one `att_<id>` root per attachment
 */
export function createWeaponModels({ THREE, index, load, baseURL = '', attachmentsFile = 'attachments.glb' }) {
  const templates = new Map();
  const attachments = new Map();
  const canonical = new Map();
  const variants = new Map();
  const roles = new Map();
  for (const [role, names] of Object.entries(index.catalog.materialRoles ?? {})) for (const name of names) roles.set(name, role);
  const finishLooks = new Map();
  for (const list of Object.values(index.catalog.finishes ?? {})) for (const finish of list) finishLooks.set(finish.id, finish.roles);
  let attachmentsReady = null;

  // Same-named role materials are identical across the pack, so every weapon draws with one material per role.
  function share(root) {
    root.traverse(node => {
      if (!node.isMesh) return;
      const swap = material => {
        if (!roles.has(material.name)) return material;
        if (!canonical.has(material.name)) canonical.set(material.name, material);
        return canonical.get(material.name);
      };
      node.material = Array.isArray(node.material) ? node.material.map(swap) : swap(node.material);
    });
  }

  function variant(material, finishId) {
    if (finishId === 'factory') return canonical.get(material.name) ?? material;
    const look = finishLooks.get(finishId)?.[roles.get(material.name)];
    if (!look) return canonical.get(material.name) ?? material;
    const key = `${material.name}|${finishId}`;
    let made = variants.get(key);
    if (!made) {
      made = (canonical.get(material.name) ?? material).clone();
      made.name = key;
      made.color.set(look.color);
      made.metalness = look.metalness;
      made.roughness = look.roughness;
      variants.set(key, made);
    }
    return made;
  }

  function prepareVariants() {
    for (const material of canonical.values()) for (const finishId of finishLooks.keys()) variant(material, finishId);
  }

  async function loadTemplate(id, lod) {
    const key = `${id}:${lod}`;
    if (templates.has(key)) return templates.get(key);
    const weapon = index.weapon(id);
    const file = lod === 0 ? weapon.model.lod0 : weapon.model.lod1;
    const promise = Promise.resolve(load(baseURL + file)).then(gltf => {
      const scene = gltf.scene;
      scene.name = `${weapon.name} (LOD${lod})`;
      share(scene);
      scene.updateMatrixWorld(true);
      return { id, lod, scene };
    });
    templates.set(key, promise);
    return promise;
  }

  async function loadAttachments() {
    attachmentsReady ??= Promise.resolve(load(baseURL + attachmentsFile)).then(gltf => {
      share(gltf.scene);
      for (const child of [...gltf.scene.children]) {
        if (!child.name.startsWith('att_')) continue;
        const id = child.name.slice(4).replaceAll('_', '-');
        child.removeFromParent();
        child.position.set(0, 0, 0);
        child.updateMatrixWorld(true);
        attachments.set(id, child);
      }
    });
    return attachmentsReady;
  }

  function clone(object) {
    const copy = object.clone(true);
    copy.traverse(node => { node.userData = { ...node.userData }; });
    return copy;
  }

  const api = {
    /** Load weapon GLBs (and the attachment library) before instancing. */
    async prepare(ids = [...index.weapons.keys()], { lods = [0], withAttachments = true } = {}) {
      const jobs = [];
      for (const id of ids) for (const lod of lods) jobs.push(loadTemplate(id, lod));
      if (withAttachments) jobs.push(loadAttachments());
      await Promise.all(jobs);
      prepareVariants();
    },
    hasAttachment: id => attachments.has(id),
    /** Build a weapon instance. Call prepare() for the id and LOD first. */
    async instance(id, { lod = 0 } = {}) {
      const template = await loadTemplate(id, lod);
      return createInstance(template);
    },
    /** One object holding every weapon, attachment and finish variant, for compileAsync and buffer upload. */
    async warmRoot() {
      const group = new THREE.Group();
      group.name = 'Weapon warm-up';
      for (const promise of templates.values()) group.add(clone((await promise).scene));
      for (const template of attachments.values()) group.add(clone(template));
      const box = new THREE.BoxGeometry(0.01, 0.01, 0.01);
      for (const material of variants.values()) group.add(new THREE.Mesh(box, material));
      group.userData.dispose = () => box.dispose();
      return group;
    },
    stats: () => ({ templates: templates.size, attachments: attachments.size, materials: canonical.size, variants: variants.size }),
    dispose() {
      for (const material of variants.values()) material.dispose();
      variants.clear();
    },
  };

  function createInstance(template) {
    const weapon = index.weapon(template.id);
    const root = new THREE.Group();
    root.name = weapon.name;
    const model = clone(template.scene);
    model.name = `${weapon.id} model`;
    root.add(model);
    const sockets = collectSockets(model);
    const magazine = findNode(model, 'part_magazine');
    const parts = new Map();
    model.traverse(node => { if (node.name?.startsWith('part_')) parts.set(node.name, node); });
    const mounted = new Map();
    const original = new Map();
    model.traverse(node => { if (node.isMesh) original.set(node, node.material); });
    let finish = 'factory';

    function applyFinish(object) {
      object.traverse(node => {
        if (!node.isMesh) return;
        const base = original.get(node) ?? node.material;
        if (!original.has(node)) original.set(node, base);
        node.material = Array.isArray(base) ? base.map(material => variant(material, finish)) : variant(base, finish);
      });
    }

    const instance = {
      id: weapon.id,
      weapon,
      root,
      model,
      /** A socket by name without the attach_ prefix; a mounted part's same-named socket wins (see the header). */
      socket(name) {
        for (const { sockets: own } of mounted.values()) if (own.has(name)) return own.get(name);
        return sockets.get(name) ?? null;
      },
      /** The weapon's own socket, ignoring mounted parts. */
      baseSocket: name => sockets.get(name) ?? null,
      part: name => parts.get(name) ?? null,
      get finish() { return finish; },
      get mounted() { return Object.fromEntries([...mounted].map(([slot, { id }]) => [slot, id])); },
      setFinish(next) {
        finish = next;
        applyFinish(root);
      },
      /** Mount `attachmentId` on `slot` (or clear the slot with null). Returns the mounted object. */
      mount(slot, attachmentId) {
        const previous = mounted.get(slot);
        if (previous) {
          previous.object?.removeFromParent();
          mounted.delete(slot);
        }
        if (!attachmentId) return null;
        for (const name of HIDDEN_BY[slot] ?? []) { const node = parts.get(name); if (node) node.visible = true; }
        if (!attachmentId) return null;
        if (slot === 'mag') { mounted.set(slot, { id: attachmentId, object: null, sockets: new Map() }); return null; }
        const template = attachments.get(attachmentId);
        const socket = sockets.get(SLOT_SOCKETS[slot]);
        if (!template) throw new Error(`Attachment ${attachmentId} is not loaded`);
        if (!socket) throw new Error(`${weapon.id} has no attach_${SLOT_SOCKETS[slot]}`);
        const object = clone(template);
        object.name = `${attachmentId} on ${weapon.id}`;
        socket.add(object);
        mounted.set(slot, { id: attachmentId, object, sockets: collectSockets(object) });
        for (const name of HIDDEN_BY[slot] ?? []) { const node = parts.get(name); if (node) node.visible = false; }
        applyFinish(object);
        return object;
      },
      /** Apply a whole build: { slot: id } plus a finish id. Slots not named are cleared. */
      configure(build = {}, finishId = 'factory') {
        for (const slot of [...mounted.keys()]) if (!build[slot]) instance.mount(slot, null);
        for (const [slot, id] of Object.entries(build)) if (mounted.get(slot)?.id !== id) instance.mount(slot, id);
        instance.setFinish(finishId);
      },
      setMagazineStretch(scale) {
        if (magazine) magazine.scale.y = scale;
      },
      /** The point the bullet leaves: a mounted muzzle device's own attach_muzzle, else the barrel's. */
      muzzleNode() { return instance.socket('muzzle'); },
      /** The line of sight: a mounted optic's attach_sight_rear/front, else the iron sights. */
      sightNodes() { return { rear: instance.socket('sight_rear'), front: instance.socket('sight_front') }; },
      /** The light or laser emitter of a mounted side attachment. */
      emitterNode() { return mounted.get('side')?.sockets.get('emit') ?? null; },
      /** A socket's position in weapon-root space (for W1's pose layer and for tests). */
      socketPosition(name, target = new THREE.Vector3()) {
        const node = instance.socket(name);
        if (!node) return null;
        root.updateMatrixWorld(true);
        const inverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
        return target.setFromMatrixPosition(node.matrixWorld).applyMatrix4(inverse);
      },
      dispose() {
        root.removeFromParent();
        mounted.clear();
      },
    };
    return instance;
  }

  return api;
}
