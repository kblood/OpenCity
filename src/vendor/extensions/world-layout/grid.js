// The world grid: square tiles (the streaming and generation unit) grouped into square macro cells (the far-field
// and rebase unit). Indices are canonical integers that never change once content ships; they are what seeds,
// manifests and caches are keyed by.

/**
 * @param {{ tile: number, cell: number, tileAnchor?: [number, number], cellAnchor?: [number, number] }} spec
 *   tileAnchor is any tile corner, so tile (0, 0) starts there; cellAnchor is any cell corner and must itself be a
 *   tile corner. Both default to [0, 0].
 */
export function createGrid({ tile, cell, tileAnchor = [0, 0], cellAnchor = [0, 0] }) {
  if (!(tile > 0) || !(cell > 0)) throw new RangeError('grid: tile and cell must be positive');
  const per = cell / tile;
  if (!Number.isInteger(per)) throw new RangeError(`grid: cell ${cell} is not a whole number of ${tile} m tiles`);
  const offX = (cellAnchor[0] - tileAnchor[0]) / tile, offZ = (cellAnchor[1] - tileAnchor[1]) / tile;
  if (!Number.isInteger(offX) || !Number.isInteger(offZ)) throw new RangeError('grid: cellAnchor must be a tile corner');
  const [ax, az] = tileAnchor;
  const grid = {
    tile, cell, tilesPerCell: per, tileAnchor: [ax, az], cellAnchor: [...cellAnchor],
    /** Tile index containing a world point. */
    tileOf(x, z) { return [Math.floor((x - ax) / tile), Math.floor((z - az) / tile)]; },
    /** [minX, minZ, maxX, maxZ] of a tile. */
    tileBounds(i, j) { return [ax + i * tile, az + j * tile, ax + (i + 1) * tile, az + (j + 1) * tile]; },
    tileCenter(i, j) { return [ax + (i + 0.5) * tile, az + (j + 0.5) * tile]; },
    tileKey(i, j) { return `${i},${j}`; },
    /** Macro cell index of a tile. */
    cellOfTile(i, j) { return [Math.floor((i - offX) / per), Math.floor((j - offZ) / per)]; },
    cellOf(x, z) { return grid.cellOfTile(...grid.tileOf(x, z)); },
    cellBounds(ci, cj) {
      const x0 = cellAnchor[0] + ci * cell, z0 = cellAnchor[1] + cj * cell;
      return [x0, z0, x0 + cell, z0 + cell];
    },
    /** Tile index ranges [i0, j0, i1, j1] (inclusive) of a cell. */
    tilesOfCell(ci, cj) {
      const i0 = offX + ci * per, j0 = offZ + cj * per;
      return [i0, j0, i0 + per - 1, j0 + per - 1];
    },
    /** Tile index ranges covering a world rectangle [minX, minZ, maxX, maxZ]. */
    tilesIn([x0, z0, x1, z1]) {
      const [i0, j0] = grid.tileOf(x0, z0), [i1, j1] = grid.tileOf(x1 - 1e-9, z1 - 1e-9);
      return [i0, j0, i1, j1];
    },
    cellsIn([x0, z0, x1, z1]) {
      const [i0, j0] = grid.cellOf(x0, z0), [i1, j1] = grid.cellOf(x1 - 1e-9, z1 - 1e-9);
      return [i0, j0, i1, j1];
    },
  };
  return grid;
}
