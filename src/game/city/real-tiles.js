// R7-5: the real city's tile grid, small enough that the legacy bundle can import it (props/layout.js) without the generator.
export const REAL_TILE = 192;
/** The anchor stays -48 (a cell corner is -432 = -48 + 192 * -2), so one 768 m cell holds exactly 4 x 4 tiles. */
export const REAL_TILE_ANCHOR = -48;
export const CURB = 0.16;
/** The tile column or row a world coordinate falls in: 192 m tiles anchored at -48 (the same grid as REAL_GRID in world/index.js). */
export const tileIndex = v => Math.floor((v - REAL_TILE_ANCHOR) / REAL_TILE);
