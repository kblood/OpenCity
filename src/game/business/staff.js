// B10 staff figures: small box people behind the counters (the legacy Wren clerk is the precedent). The kit decides what a clerk is
// doing (idle / serving / hands-up / cowering / fleeing, `biz.staff(id)`); this module only animates it. Shared geometry and materials,
// four meshes and two arm pivots per person, nothing allocated per frame.
import * as THREE from 'three';

const ROLE = { clerk: 0x3f7f4f, cook: 0xe8e4da, cashier: 0xc0392b, attendant: 0xd9822b, guard: 0x28313b, teller: 0x2f5f8f, mechanic: 0x4a5560, stylist: 0x8a4a78 };
const SKIN = [0xd98958, 0xb47c5e, 0x8d5b3f, 0xe3b48f];
const geometry = {
  leg: new THREE.BoxGeometry(0.15, 0.8, 0.2), torso: new THREE.BoxGeometry(0.46, 0.75, 0.31), head: new THREE.BoxGeometry(0.27, 0.3, 0.27),
  cap: new THREE.BoxGeometry(0.3, 0.09, 0.3), arm: new THREE.BoxGeometry(0.13, 0.5, 0.14),
};
const materials = new Map();
const material = color => { if (!materials.has(color)) materials.set(color, new THREE.MeshStandardMaterial({ color, roughness: 0.9 })); return materials.get(color); };
const FLEE_SPEED = 3.6;

export function createStaffFigures({ parent }) {
  const figures = [];
  const root = new THREE.Group();
  root.name = 'Business staff';
  parent.add(root);
  return {
    root,
    /** One person for a staff slot. position/yaw are world; `flee` the point they run to (world). */
    add({ businessId, id, role, position, yaw, flee }) {
      const group = new THREE.Group();
      group.name = `Staff ${businessId}/${id}`;
      const skin = material(SKIN[figures.length % SKIN.length]);
      const part = (geo, mat, x, y, z) => { const mesh = new THREE.Mesh(geo, mat); mesh.position.set(x, y, z); group.add(mesh); return mesh; };
      for (const x of [-0.11, 0.11]) part(geometry.leg, material(0x2d3037), x, 0.4, 0);
      part(geometry.torso, material(ROLE[role] ?? ROLE.clerk), 0, 1.17, 0);
      part(geometry.head, skin, 0, 1.7, 0);
      part(geometry.cap, material(0x332b28), 0, 1.89, 0);
      const arms = [-0.3, 0.3].map(x => {
        const pivot = new THREE.Group();
        pivot.position.set(x, 1.5, 0);
        const mesh = new THREE.Mesh(geometry.arm, skin);
        mesh.position.y = -0.22;
        pivot.add(mesh);
        group.add(pivot);
        return pivot;
      });
      group.position.set(position[0], position[1], position[2]);
      group.rotation.y = yaw;
      root.add(group);
      const figure = { businessId, id, group, arms, spot: [...position], yaw, flee: flee ?? position, phase: Math.random() * 6, gone: false, pose: 'idle' };
      figures.push(figure);
      return figure;
    },
    /** Animate one figure to `mode`. */
    pose(figure, mode, dt, time) {
      const { group, arms } = figure;
      if (mode === 'fleeing') {
        if (figure.gone) return;
        const dx = figure.flee[0] - group.position.x, dz = figure.flee[2] - group.position.z, d = Math.hypot(dx, dz);
        if (d < 0.35) { figure.gone = true; group.visible = false; return; }
        group.rotation.y = Math.atan2(dx, dz);
        const step = Math.min(d, FLEE_SPEED * dt);
        group.position.x += dx / d * step;
        group.position.z += dz / d * step;
        arms[0].rotation.x = Math.sin(time * 14) * 0.9;
        arms[1].rotation.x = -Math.sin(time * 14) * 0.9;
        group.scale.y = 1;
        group.position.y = figure.spot[1] + Math.abs(Math.sin(time * 14)) * 0.06;
        figure.pose = mode;
        return;
      }
      if (figure.pose === 'fleeing' || figure.gone) {
        // back to the till when the shop reopens
        figure.gone = false;
        group.visible = true;
        group.position.set(figure.spot[0], figure.spot[1], figure.spot[2]);
        group.rotation.y = figure.yaw;
      }
      figure.pose = mode;
      group.position.y = figure.spot[1];
      if (mode === 'hands-up') {
        group.scale.y = 1;
        arms[0].rotation.set(Math.PI * 0.93, 0, 0.15);
        arms[1].rotation.set(Math.PI * 0.93, 0, -0.15);
      } else if (mode === 'cowering') {
        group.scale.y = 0.62;
        arms[0].rotation.set(Math.PI * 0.8, 0, 0.5);
        arms[1].rotation.set(Math.PI * 0.8, 0, -0.5);
      } else if (mode === 'serving') {
        group.scale.y = 1;
        const nod = Math.sin(time * 3.2 + figure.phase);
        arms[0].rotation.set(-0.7 + nod * 0.25, 0, 0);
        arms[1].rotation.set(-0.7 - nod * 0.25, 0, 0);
      } else {
        group.scale.y = 1;
        const breathe = Math.sin(time * 1.4 + figure.phase) * 0.04;
        arms[0].rotation.set(breathe, 0, 0);
        arms[1].rotation.set(-breathe, 0, 0);
      }
    },
    figures,
    dispose() {
      root.removeFromParent();
      for (const geo of Object.values(geometry)) geo.dispose();
      for (const mat of materials.values()) mat.dispose();
      materials.clear();
    },
  };
}
