// Compares a dented clone with its pristine source node by node. Returns the displaced vertices' centroid and mean displacement
// in the clone's own (model) space; dents leave untouched geometry shared with the source. A test and tuning probe.
export function measureDents(THREE, root, pristine) {
  root.updateWorldMatrix(true, true);
  const toModel = root.matrixWorld.clone().invert();
  const normal = new THREE.Matrix3();
  const sum = [0, 0, 0], push = [0, 0, 0], at = new THREE.Vector3(), delta = new THREE.Vector3();
  let vertices = 0, peak = 0;
  const meshes = [];
  root.traverse(node => {
    if (!node.isMesh) return;
    const original = pristine.getObjectByName(node.name);
    if (!original?.isMesh || original.geometry === node.geometry) return;
    const after = node.geometry.attributes.position, before = original.geometry.attributes.position;
    if (after.count !== before.count) return;
    const matrix = toModel.clone().multiply(node.matrixWorld);
    normal.setFromMatrix4(matrix);
    let count = 0;
    for (let i = 0; i < after.count; i++) {
      delta.set(after.getX(i) - before.getX(i), after.getY(i) - before.getY(i), after.getZ(i) - before.getZ(i));
      if (delta.lengthSq() < 1e-10) continue;
      at.fromBufferAttribute(before, i).applyMatrix4(matrix);
      delta.applyMatrix3(normal);
      for (let k = 0; k < 3; k++) { sum[k] += at.getComponent(k); push[k] += delta.getComponent(k); }
      peak = Math.max(peak, delta.length());
      count++;
    }
    vertices += count;
    if (count) meshes.push(node.name);
  });
  const round = (value, scale = 1000) => Math.round(value * scale) / scale;
  return { vertices, peak: round(peak, 1e6), meshes,
    centroid: vertices ? sum.map(value => round(value / vertices)) : null,
    push: vertices ? push.map(value => round(value / vertices, 1e6)) : null };
}
