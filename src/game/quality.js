// Ordered to match the GameSystems host's global quality levels.
// budgetPixels (P1) caps the drawing-buffer size, so a 1440p or 4K window at MEDIUM and below does not shade several times the
// pixels of a 1080p one; at 1920x1080 (and smaller) every tier keeps its full ratio. HIGH is uncapped.
export const QUALITY_NAMES = Object.freeze(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']);
export const QUALITY = Object.freeze({
  MINIMAL: { distance: 56, facade: 0, roof: 0, shadows: false, pixels: 0.8, idleHz: 0, budgetPixels: 1.4e6 },
  LOW: { distance: 88, facade: 0, roof: 38, shadows: false, pixels: 1, idleHz: 0, budgetPixels: 2.2e6 },
  MEDIUM: { distance: 135, facade: 55, roof: 66, shadows: true, pixels: 1.15, idleHz: 12, budgetPixels: 3e6 },
  HIGH: { distance: 205, facade: 106, roof: 120, shadows: true, pixels: 1.6, idleHz: 12, budgetPixels: Infinity },
});

export function qualityLevel(queryValue) {
  const index = QUALITY_NAMES.indexOf(queryValue?.toUpperCase());
  return index < 0 ? 2 : index;
}
