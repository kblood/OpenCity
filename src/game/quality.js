// Ordered to match the GameSystems host's global quality levels.
export const QUALITY_NAMES = Object.freeze(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH']);
export const QUALITY = Object.freeze({
  MINIMAL: { distance: 56, facade: 0, roof: 0, shadows: false, pixels: 0.8, idleHz: 0 },
  LOW: { distance: 88, facade: 0, roof: 38, shadows: false, pixels: 1, idleHz: 0 },
  MEDIUM: { distance: 135, facade: 55, roof: 66, shadows: false, pixels: 1.15, idleHz: 12 },
  HIGH: { distance: 205, facade: 106, roof: 120, shadows: true, pixels: 1.6, idleHz: 12 },
});

export function qualityLevel(queryValue) {
  const index = QUALITY_NAMES.indexOf(queryValue?.toUpperCase());
  return index < 0 ? 2 : index;
}
