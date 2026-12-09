// Render-traversal LOD for skinned rigs: a bone draws nothing (the skinned mesh draws the skin), yet three.js's render list
// pass (`projectObject`, once per camera and per shadow map) visits every visible node, and a character rig is mostly bones
// (~70 of its ~85 nodes). hideBones(root) sets `visible = false` on each bone whose subtree holds nothing but bones, so the
// pass stops at the first such bone: the legs, arms, fingers and face of a rig are skipped, the chain down to a hat on the
// head bone stays. The skinned meshes, the skeleton and the world matrices are unaffected (three skins from bone
// matrices, and the scene update walks hidden nodes too). Attaching something to a bone later (a weapon in a hand) shows
// the chain down to it again.
//
// Engine-free: works on any three.js-shaped graph (`isBone`, `children`, `visible`, `addEventListener`).

/**
 * Hides the bones under `root` that have only bones below them, and keeps that true as children are added to or removed
 * from those bones. Returns a function that shows them again and stops listening.
 */
export function hideBones(root) {
  const hidden = new Set(), bones = [];
  root.traverse(node => { if (node.isBone === true) bones.push(node); });
  /** Post-order: true when `node`'s subtree holds anything that is not a bone; hides bone subtrees that do not. */
  const apply = node => {
    let holds = false;
    for (const child of node.children) {
      if (child.isBone !== true) holds = true;
      if (apply(child)) holds = true;
    }
    if (node.isBone === true) {
      if (!holds && node.visible === true) { node.visible = false; hidden.add(node); }
      else if (holds && hidden.has(node)) { node.visible = true; hidden.delete(node); }
    }
    return holds;
  };
  const refresh = () => apply(root);
  for (const bone of bones) {
    bone.addEventListener('childadded', refresh);
    bone.addEventListener('childremoved', refresh);
  }
  refresh();
  return () => {
    for (const bone of bones) {
      bone.removeEventListener('childadded', refresh);
      bone.removeEventListener('childremoved', refresh);
    }
    for (const bone of hidden) bone.visible = true;
    hidden.clear();
  };
}
