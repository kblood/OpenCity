/** Shared static terrain descriptor. Height rows are indexed [z][x] in a Y-up grid. */
export function terrainMesh(shape) {
  if (shape.type === 'trimesh') {
    const vertices = Array.from(shape.vertices).flat();
    const indices = shape.indices ? Array.from(shape.indices).flat() : Array.from({ length: vertices.length / 3 }, (_, i) => i);
    if (!vertices.length || vertices.length % 3 || !indices.length || indices.length % 3 ||
        !vertices.every(Number.isFinite) || !indices.every(i => Number.isInteger(i) && i >= 0 && i < vertices.length / 3)) {
      throw new TypeError('Invalid trimesh vertices or indices');
    }
    return { vertices, indices };
  }
  const heights = shape.heights ?? shape.data, size = shape.elementSize ?? 1;
  if (!Array.isArray(heights) || heights.length < 2 || heights[0]?.length < 2 ||
      !heights.every(row => row.length === heights[0].length && Array.from(row).every(Number.isFinite)) ||
      !(size > 0) || !Number.isFinite(size)) throw new TypeError('Invalid heightfield grid');
  const vertices = [], indices = [], width = heights[0].length;
  for (let z = 0; z < heights.length; z++) {
    for (let x = 0; x < width; x++) {
      vertices.push(x * size, heights[z][x], z * size);
      if (x + 1 < width && z + 1 < heights.length) {
        const i = z * width + x;
        indices.push(i, i + width, i + 1, i + 1, i + width, i + width + 1);
      }
    }
  }
  return { vertices, indices };
}
