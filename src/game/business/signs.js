// B10 shop signs: every sign shares one canvas atlas and one merged mesh (two draws would be too many for twenty signs).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const SLOT = 112, PAD = 8, W = 512, H = 96;

/** signs: [{ text, at: [x,y,z], yaw, width, height, background }]. Returns the mesh and a dispose. */
export function buildSigns(parent, signs) {
  if (!signs.length || typeof document === 'undefined') return { mesh: null, dispose() {} };
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = SLOT * signs.length;
  const ctx = canvas.getContext('2d');
  ctx.font = 'bold 40px sans-serif';
  ctx.textAlign = 'center';
  signs.forEach(({ text, background }, slot) => {
    ctx.fillStyle = background;
    ctx.fillRect(0, slot * SLOT, W, SLOT);
    ctx.fillStyle = '#fff2d6';
    ctx.fillText(text, W / 2, slot * SLOT + PAD + 62, W - 24);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshBasicMaterial({ map: texture });
  const faces = signs.map(({ at, yaw, width, height }, slot) => {
    const face = new THREE.PlaneGeometry(width, height);
    const v0 = 1 - (slot * SLOT + PAD + H) / canvas.height, v1 = 1 - (slot * SLOT + PAD) / canvas.height;
    const uv = face.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setY(i, v0 + uv.getY(i) * (v1 - v0));
    face.rotateY(yaw);
    face.translate(at[0], at[1], at[2]);
    return face;
  });
  const geometry = mergeGeometries(faces);
  for (const face of faces) face.dispose();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'Business signs';
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  parent.add(mesh);
  return { mesh, dispose() { mesh.removeFromParent(); geometry.dispose(); texture.dispose(); material.dispose(); } };
}
