// C12: puts a look (people/appearance.js) on a CharacterCreator rig without changing its shader programs. Skin, hair and
// garment colours are material colours; a hat is one shared geometry per kind (public/assets/characters/hats.json, made
// by tools/character-hats.mjs from MakeHuman assets) on the head bone, with its own colour.
import * as THREE from 'three';

// Head half-width of the hm08 base mesh the hats were fitted to (tools/character-hats.mjs anchor), in metres.
const FITTED_HALF_WIDTH = 0.0751;
let hatGeometries = null;
let loading = null;

/** Loads the hat meshes once (call before prepareRig with hats). */
export function loadHats(url = new URL('assets/characters/hats.json', document.baseURI)) {
  loading ??= fetch(url).then(response => {
    if (!response.ok) throw new Error(`hats.json: HTTP ${response.status}`);
    return response.json();
  }).then(({ hats }) => {
    hatGeometries = {};
    for (const [kind, hat] of Object.entries(hats)) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(hat.positions, 3));
      geometry.setIndex(hat.index);
      geometry.computeVertexNormals();
      geometry.name = `Hat ${hat.name}`;
      hatGeometries[kind] = geometry;
    }
    return hatGeometries;
  });
  return loading;
}

/** Skinned rest-pose vertices of `mesh` above `minY` (bind space), in the character root frame. */
function headPoints(mesh, inverse, minY = 1.35) {
  const points = [];
  if (!mesh?.isSkinnedMesh) return points;
  const position = mesh.geometry.attributes.position;
  const vertex = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    if (position.getY(i) < minY) continue;
    mesh.getVertexPosition(i, vertex);
    points.push(vertex.applyMatrix4(mesh.matrixWorld).applyMatrix4(inverse).clone());
  }
  return points;
}

/**
 * Where a hat sits on this rig, in the character root frame: on top of the skinned scalp at rest, or on the hair where
 * the hair stands higher (a bob or a ponytail lifts and widens the hat a little so the hair does not show through it).
 */
function headFit(character, hairMeshes = []) {
  const body = character.body ?? character.meshes?.find(mesh => mesh.name === 'Body');
  const root = character.root;
  root.updateMatrixWorld(true);
  const inverse = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const points = headPoints(body, inverse);
  if (!points.length) return { top: new THREE.Vector3(0, 1.66, 0.04), halfWidth: FITTED_HALF_WIDTH };
  const topY = Math.max(...points.map(p => p.y));
  const crown = points.filter(p => p.y > topY - 0.04);
  const top = new THREE.Vector3(crown.reduce((s, p) => s + p.x, 0) / crown.length, topY, crown.reduce((s, p) => s + p.z, 0) / crown.length);
  const band = points.filter(p => p.y > topY - 0.1);
  const xs = band.map(p => p.x);
  let halfWidth = (Math.max(...xs) - Math.min(...xs)) / 2;
  // Hair under the crown (within the head's width of its centre) and at the band's height.
  const hair = hairMeshes.flatMap(mesh => headPoints(mesh, inverse))
    .filter(p => Math.hypot(p.x - top.x, p.z - top.z) < halfWidth * 1.3 && p.y > topY - 0.1);
  if (hair.length) {
    const hairTop = Math.max(...hair.map(p => p.y));
    top.y += THREE.MathUtils.clamp(hairTop - topY - 0.004, 0, 0.035);
    const hairXs = hair.filter(p => p.y > topY - 0.085 && p.y < topY - 0.06).map(p => p.x);
    if (hairXs.length) halfWidth = Math.max(halfWidth, (Math.max(...hairXs) - Math.min(...hairXs)) / 2 * 0.96);
  }
  return { top, halfWidth };
}

/**
 * Prepares a rig for looks: finds its tintable materials and, when `hat` is true, adds a hidden hat on the head bone.
 * Call once at creation, in the rest pose, before the rig is placed in the world, after loadHats() resolved.
 */
export function prepareRig(character, { hat = false } = {}) {
  const skin = [], hair = [], hairMeshes = [];
  character.root.traverse(object => {
    for (const material of [].concat(object.material ?? [])) {
      const name = material?.name ?? '';
      if (name === 'Skin') skin.push(material);
      else if (name.startsWith('Hair') || name === 'Eyebrow') hair.push(material);
      if (name.startsWith('Hair') && object.isSkinnedMesh) hairMeshes.push(object);
    }
  });
  const rig = { character, skin: [...new Set(skin)], hair: [...new Set(hair)], hat: null, look: null };
  if (hat && character.headBone && hatGeometries) {
    const { top, halfWidth } = headFit(character, [...new Set(hairMeshes)]);
    const material = new THREE.MeshStandardMaterial({ color: '#1b2438', roughness: 0.75, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(hatGeometries.police, material);
    mesh.name = 'Character hat';
    mesh.position.copy(top);
    mesh.scale.setScalar(THREE.MathUtils.clamp(halfWidth / FITTED_HALF_WIDTH, 0.85, 1.2));
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    character.root.add(mesh);
    mesh.updateMatrixWorld(true);
    character.headBone.attach(mesh);
    rig.hat = mesh;
  }
  return rig;
}

const tint = (material, hex) => {
  material.color.set(hex);
  const gain = Number(material.userData?.tint?.gain);
  if (gain > 0 && gain !== 1) material.color.multiplyScalar(gain);
};

/** Recolours the rig to `look` (skin, hair, garments, hat). Material colours only: no compile, no upload. */
export function dressRig(rig, look) {
  if (!rig || !look || rig.look === look || rig.character.disposed) return;
  rig.look = look;
  const { character } = rig;
  if (character.values) Object.assign(character.values, { skin: look.skin, hairColor: look.hairColor });
  for (const material of rig.skin) tint(material, look.skin);
  for (const material of rig.hair) tint(material, look.hairColor);
  const worn = character.clothing?.worn?.() ?? [];
  for (const [id, colors] of Object.entries(look.colors)) {
    if (!worn.includes(id)) continue;
    character.clothing.setColor(id, 'primary', colors.primary);
    if (colors.secondary) character.clothing.setColor(id, 'secondary', colors.secondary);
  }
  if (rig.hat && look.hat) {
    rig.hat.geometry = hatGeometries[look.hat.kind] ?? hatGeometries.police;
    rig.hat.material.color.set(look.hat.color);
  }
}

/** Shows or hides the rig's hat (the look decides its kind and colour). */
export function showHat(rig, visible) {
  if (rig?.hat) rig.hat.visible = Boolean(visible && rig.look?.hat);
}

export function disposeRig(rig) {
  if (!rig?.hat) return;
  rig.hat.removeFromParent();
  rig.hat.material.dispose();
}

let warmRoot = null;
/** One mesh per hat geometry, for the activation warm-up (A7g: upload every variant before play). */
export function hatWarmRoot() {
  if (warmRoot || !hatGeometries) return warmRoot;
  warmRoot = new THREE.Group();
  warmRoot.name = 'Hat warm-up';
  const material = new THREE.MeshStandardMaterial({ color: '#1b2438', roughness: 0.75, side: THREE.DoubleSide });
  for (const geometry of Object.values(hatGeometries)) warmRoot.add(new THREE.Mesh(geometry, material));
  return warmRoot;
}
