/**
 * Batch immutable instances by horizontal world cell. Matrices are relative to parent, and
 * geometry and material remain caller-owned. Levels are ordered from lowest to highest.
 *
 * `cellSize: Infinity` puts everything in one batch (one draw). An instance may carry an `id`: `hide(id)` collapses that
 * instance to a point without touching the batch's count, bounds or buffers' size, and `show(id)` puts it back, so a prop
 * that is smashed or taken away leaves its batch cleanly. `reset()` shows every hidden instance again.
 */
export function createStaticInstances({ THREE, parent, geometry, material, instances, cellSize, levelCount }) {
  const cells = new Map();
  for (const instance of instances) {
    const { 12: x, 14: z } = instance.matrix.elements;
    const key = Number.isFinite(cellSize) ? `${Math.floor(x / cellSize)},${Math.floor(z / cellSize)}` : 'all';
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(instance);
  }

  const batches = [];
  const slots = new Map();
  const hidden = new Set();
  const collapsed = new THREE.Matrix4().makeScale(0, 0, 0);
  for (const [key, items] of cells) {
    items.sort((a, b) => a.level - b.level);
    const mesh = new THREE.InstancedMesh(geometry, material, items.length);
    mesh.name = `${parent.name || 'Static instances'} ${key}`;
    const counts = Array(levelCount).fill(0);
    items.forEach(({ id, matrix, color, level }, i) => {
      if (id !== undefined) slots.set(id, { mesh, index: i, matrix });
      mesh.setMatrixAt(i, matrix);
      if (color) mesh.setColorAt(i, color);
      counts[level]++;
    });
    for (let level = 1; level < counts.length; level++) counts[level] += counts[level - 1];
    // Keep the full bounds across level changes to avoid recomputing them while switching quality.
    mesh.computeBoundingSphere();
    parent.add(mesh);
    batches.push({ mesh, counts });
  }

  function place(id, visible) {
    const slot = slots.get(id);
    if (!slot) return false;
    if (visible ? !hidden.delete(id) : hidden.has(id)) return false;
    if (!visible) hidden.add(id);
    slot.mesh.setMatrixAt(slot.index, visible ? slot.matrix : collapsed);
    slot.mesh.instanceMatrix.needsUpdate = true;
    return true;
  }

  return {
    hide: id => place(id, false),
    show: id => place(id, true),
    reset() { for (const id of [...hidden]) place(id, true); },
    get hiddenCount() { return hidden.size; },
    setLevel(level) {
      for (const { mesh, counts } of batches) {
        mesh.count = counts[level];
        mesh.visible = mesh.count > 0;
      }
    },
    dispose() {
      for (const { mesh } of batches) {
        mesh.removeFromParent();
        mesh.dispose();
      }
      batches.length = 0;
    },
  };
}
