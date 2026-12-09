// B10 shop decor: everything that makes a storefront read as a shop and is not part of the city's collision boxes: window glass, awnings,
// shelf boards and products, ceiling lights, screens, menu boards, racks, chairs. Boxes are collected per unit in the unit's local frame,
// then merged into a few meshes (solid / glow / glass) per detail level so a unit costs 1-3 draw calls per level it shows.
//
// Levels: 0 = always (the facade, walls, counter, door), 1 = LOW and up (shelf boards, glass, light panels), 2 = MEDIUM and up (products,
// furniture, small props), 3 = HIGH (extra props, price tags, clutter). A tier shows every level up to its own.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const TIER_LEVEL = { MINIMAL: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };
const unit = new THREE.BoxGeometry(1, 1, 1);

function colorOf(value) { return new THREE.Color(value); }

/** A unit's local frame: +z is the front (street side). `yaw` is 0 or PI; `cx`, `cz` is the unit's origin in the world. */
export function makeLocal({ cx, cz, yaw, y = 0 }) {
  const flip = Math.abs(yaw) > 1;
  return {
    yaw, y,
    point: (x, h, z) => flip ? [cx - x, y + h, cz - z] : [cx + x, y + h, cz + z],
  };
}

/**
 * parent: scene group. units: [{ id, local, boxes: [{ level, kind: 'solid'|'glow'|'glass', at: [x, y, z], size: [w, h, d], color, rx?, ry? }] }]
 * Returns { setTier, setNight, setNear, dispose }.
 */
export function buildDecor({ parent, units, tier = 'HIGH' }) {
  const group = new THREE.Group();
  group.name = 'Shop decor';
  parent.add(group);
  const materials = {
    solid: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.02 }),
    glow: new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }),
    glass: new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, opacity: 0.3, roughness: 0.08, metalness: 0.1, depthWrite: false }),
  };
  const parts = [];   // { unit, level, mesh, kind }
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  for (const unitDef of units) {
    const { id, local, boxes } = unitDef;
    const buckets = new Map();
    for (const { level, kind, at, size, color, rx = 0, ry = 0 } of boxes) {
      const geometry = unit.clone();
      const matrix = new THREE.Matrix4().compose(new THREE.Vector3(...local.point(at[0], at[1], at[2])),
        new THREE.Quaternion().setFromEuler(euler.set(rx, ry + local.yaw, 0)), new THREE.Vector3(...size));
      geometry.applyMatrix4(matrix);
      const count = geometry.attributes.position.count;
      const colors = new Float32Array(count * 3);
      const c = colorOf(color);
      for (let i = 0; i < count; i++) { colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b; }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geometry.deleteAttribute('uv');
      const key = `${level}:${kind}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(geometry);
    }
    for (const [key, list] of buckets) {
      const [level, kind] = key.split(':');
      const geometry = mergeGeometries(list);
      for (const piece of list) piece.dispose();
      const mesh = new THREE.Mesh(geometry, materials[kind]);
      mesh.name = `Decor ${id} L${level} ${kind}`;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.castShadow = false;
      mesh.receiveShadow = kind === 'solid';
      if (kind === 'glass') mesh.renderOrder = 2;
      group.add(mesh);
      parts.push({ id, level: Number(level), mesh, kind });
    }
  }
  let shown = TIER_LEVEL[tier] ?? 3;
  let near = null;     // Set of unit ids close enough to draw, or null for all
  const apply = () => { for (const part of parts) part.mesh.visible = part.level <= shown && (!near || near.has(part.id)); };
  apply();
  return {
    group,
    setTier(next) { shown = TIER_LEVEL[next] ?? 3; apply(); },
    /** 0 = bright day (glow panels look like paint), 1 = night (full glow). Closed units dim their glow through `dim`. */
    setNight(night, dim = 1) {
      materials.glow.color.setScalar(0.55 + 0.45 * Math.max(night, 0) * dim);
      materials.glass.emissive.setRGB(1, 0.82, 0.5).multiplyScalar(0.42 * Math.max(night, 0) * dim);   // lit shop windows after dark
    },
    setNear(ids) { near = ids; apply(); },
    dispose() { group.removeFromParent(); for (const part of parts) part.mesh.geometry.dispose(); for (const m of Object.values(materials)) m.dispose(); },
  };
}
