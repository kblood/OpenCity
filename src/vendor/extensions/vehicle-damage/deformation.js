import { CRUMPLE_TIERS } from './crumple.js';
export { CRUMPLE_CURVE, CRUMPLE_TIERS, classifyMesh, createCrumple, crumpleCurve, crumpleDepth, crumpleEnergy, crumpleRadius, crumpleSoftness, damageDepth } from './crumple.js';

// Per-tier damage budgets: `vertices` is the most vertices one hit may crush (see CRUMPLE_TIERS), `debris` the loose-part pool.
// Every tier crumples; LOW and MINIMAL crush the lighter LOD meshes they render with smaller caps and no folds on MINIMAL.
export const DAMAGE_BUDGETS = Object.freeze(Object.fromEntries(Object.entries({ HIGH: 24, MEDIUM: 10, LOW: 3, MINIMAL: 0 })
  .map(([tier, debris]) => [tier, Object.freeze({ vertices: CRUMPLE_TIERS[tier].vertices, debris })])));

export function partDamage(part, amount) {
  if (amount >= (part.detach ?? Infinity)) return 'detached';
  if (amount >= (part.open ?? Infinity)) return part.kind === 'glass' ? 'cracked' : 'open';
  return null;
}
