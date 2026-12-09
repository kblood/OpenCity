// Tiles own prebuilt meshes and suspended static bodies. Movement only changes
// scene and broadphase membership. The extra retention band avoids churn.
export function distanceToTile({ minX, maxX, minZ, maxZ }, x, z) {
  return Math.hypot(Math.max(minX - x, 0, x - maxX), Math.max(minZ - z, 0, z - maxZ));
}

export function createTileStream(tiles, enter, leave) {
  const active = new Set();
  const rows = new Map();
  const { minX = 0, minZ = 0, maxX = 1, maxZ = 1 } = tiles[0] ?? {};
  const width = maxX - minX, depth = maxZ - minZ;
  for (const tile of tiles) {
    const column = (tile.minX - minX) / width;
    const row = (tile.minZ - minZ) / depth;
    if (!rows.has(row)) rows.set(row, new Map());
    rows.get(row).set(column, tile);
  }
  let additions = [], removals = [];
  let lastX = Infinity, lastZ = Infinity, radius;
  let loaded = 0, unloaded = 0, peakMs = 0, lastWorkAt;

  function load(tile) {
    enter(tile);
    active.add(tile);
    loaded++;
  }

  function unload(tile) {
    leave(tile);
    active.delete(tile);
    unloaded++;
  }

  return {
    update(x, z, nextRadius, force = false) {
      const travelled = Math.hypot(x - lastX, z - lastZ);
      if (force || nextRadius !== radius || travelled >= 8) {
        lastX = x;
        lastZ = z;
        radius = nextRadius;
        additions = [];
        removals = [];
        for (const tile of tiles) {
          const distance = distanceToTile(tile, x, z);
          if (!active.has(tile) && distance <= radius) additions.push({ tile, distance });
          if (active.has(tile) && distance > radius + 24) removals.push({ tile, distance });
        }
        additions.sort((a, b) => b.distance - a.distance);
        removals.sort((a, b) => a.distance - b.distance);
      }
      if (!additions.length && !removals.length) return false;
      const start = performance.now();
      lastWorkAt = start;
      // Teleports and checkpoint loads need an immediate safe landing zone.
      // Ordinary motion maintains a margin ahead of the visible/physical area.
      if (force || travelled >= 45) {
        while (additions.length) load(additions.pop().tile);
        while (removals.length) unload(removals.pop().tile);
      } else {
        if (additions.length) load(additions.pop().tile);
        if (removals.length) unload(removals.pop().tile);
      }
      peakMs = Math.max(peakMs, performance.now() - start);
      return true;
    },
    get size() { return active.size; },
    contains(x, z) {
      const gridX = (x - minX) / width, gridZ = (z - minZ) / depth;
      const col = Math.floor(gridX), row = Math.floor(gridZ);
      const next = rows.get(row);
      const onColumnEdge = x === minX + col * width;
      if (active.has(next?.get(col)) || onColumnEdge && active.has(next?.get(col - 1))) return true;
      if (z !== minZ + row * depth) return false;
      // Tile bounds include the edge. A loaded neighbor can cover it if the primary tile is absent.
      const previous = rows.get(row - 1);
      return active.has(previous?.get(col)) || onColumnEdge && active.has(previous?.get(col - 1));
    },
    stats: () => ({ active: active.size, loaded, unloaded, pending: additions.length + removals.length, peakMs, lastWorkAt }),
  };
}
