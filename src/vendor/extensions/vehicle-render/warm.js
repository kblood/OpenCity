import * as THREE from 'three';
import { createDamageVisual } from '../vehicle-damage/visuals.js';
import { classifyMesh } from '../vehicle-damage/deformation.js';
import { WHEEL_NODES } from './wheel-nodes.js';

// Staged copies of a car that run the damage shaders once while the game loads, so the first scratch or crash does not link a
// program inside a frame.

/** A copy of `source` with the scratch shader patched in, or null when the scratch system has nothing to draw. */
export function scratchStage(source, scratches, quality) {
  const root = source.clone(true);
  const skin = scratches.attach(root, { quality, wheels: WHEEL_NODES });
  return skin.warm() ? { root, skin } : null;
}

/**
 * Cracks every pane of a staged car copy in place, through the real damage path, so the map, projected UVs and material flags
 * match gameplay. Returns the damage visual and the cracked meshes, or null without glass.
 */
export function crackGlass(root, rig, quality, skin) {
  const parts = [], zones = {}, staged = new Set();
  for (const part of rig?.parts ?? []) {
    const pane = part.kind === 'glass' && root.getObjectByName(part.node);
    if (!pane) continue;
    parts.push(part);
    pane.traverse(node => staged.add(node));
    for (const zone of [part.zone].flat()) zones[zone] = part.open;
  }
  // The crumple's model-agnostic breakage cracks every mesh it classifies as glass, lamp lenses and unnamed panes
  // included. Crack those too; a first crash otherwise linked their programs inside the frame (0.2-1.6 s in A7g).
  // They stay in place in the car copy: a mirrored lens needs its flipSided variant.
  const wheels = [...WHEEL_NODES, ...(rig?.wheels ?? [])];
  root.updateMatrixWorld(true);
  root.traverse(node => {
    if (staged.has(node) || classifyMesh(node, root, { wheels }) !== 'glass') return;
    node.name = `crack-stage-${parts.length}`;
    staged.add(node);
    parts.push({ node: node.name, zone: 'crumple', kind: 'glass', open: 0, detach: Infinity });
    zones.crumple = 1;
  });
  if (!parts.length) return null;
  // A car scratched before its glass breaks cracks scratch-patched materials: hand the damage visual the stage's skin.
  const damage = createDamageVisual({ THREE, root, rig: { parts }, quality, scratches: skin && { attach: () => skin } });
  damage.apply({ health: 1 }, zones);
  return { damage, staged };
}

/** A copy holding only the cracked panes of a car (scratch-patched when a scratch system is given). */
export function crackedGlassStage(source, rig, quality, scratches) {
  const root = source.clone(true);
  const skin = scratches?.attach(root, { quality, wheels: WHEEL_NODES });
  const cracked = crackGlass(root, rig, quality, skin);
  if (!cracked) return null;
  const drop = [];
  root.traverse(node => { if (node.isMesh && !cracked.staged.has(node)) drop.push(node); });
  for (const node of drop) node.removeFromParent();
  return { root, damage: cracked.damage };
}
