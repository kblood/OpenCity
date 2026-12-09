import { withLODDetail } from './lod-detail.js';

// Ordered to match the GameSystems host's global quality levels.
// budgetPixels (P1) caps the drawing-buffer size, so a 1440p or 4K window at MEDIUM and below does not shade several times the
// pixels of a 1080p one; at 1920x1080 (and smaller) every tier keeps its full ratio. HIGH is uncapped.
// facade / roof: how far window facades and roof caps are drawn. L1: every tier keeps them to the edge of its draw distance
// (city chunks stream to distance + 18), so a building never turns into a plain box as it recedes.
export const QUALITY_NAMES = Object.freeze(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']);
// lodDetail balanced (lod-detail.js, part `facades`): window facades and roof caps keep their pre-L1 ranges (the facade program
// is the heaviest fragment shader in the city); LOW keeps near facades instead of none.
export const QUALITY = withLODDetail({
  MINIMAL: { distance: 56, facade: 74, roof: 74, shadows: false, pixels: 0.8, idleHz: 0, budgetPixels: 1.4e6 },
  LOW: { distance: 88, facade: 106, roof: 106, shadows: false, pixels: 1, idleHz: 0, budgetPixels: 2.2e6 },
  MEDIUM: { distance: 135, facade: 153, roof: 153, shadows: true, pixels: 1.15, idleHz: 12, budgetPixels: 3e6 },
  HIGH: { distance: 205, facade: 223, roof: 223, shadows: true, pixels: 1.6, idleHz: 12, budgetPixels: Infinity },
}, {
  HIGH: { facade: 106, roof: 120 },
  MEDIUM: { facade: 55, roof: 66 },
  LOW: { facade: 30, roof: 38 },
}, 'facades');

export function qualityLevel(queryValue) {
  const index = QUALITY_NAMES.indexOf(queryValue?.toUpperCase());
  return index < 0 ? 2 : index;
}
