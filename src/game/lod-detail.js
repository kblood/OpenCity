// L1-perf: the per-tier level-of-detail realism switch. `full` keeps L1's long mesh ranges (car meshes, live parked cars and
// CharacterCreator rigs far out); `balanced` draws the same far city (car impostors and far people to the draw distance) but
// hands over to the cheap levels sooner, so the tier keeps its frame rate. Each tier defaults to the setting that meets its
// frame-rate budget (docs/L1_LOD_NOTES.md has the bench).
//
// Page parameters, for players who want the full look and for A/B benches on one build:
//   ?lodDetail=full | balanced            every tier
//   ?lodDetail=HIGH:full,MEDIUM:balanced  per tier
//   ?lodFull=cars,people                  these parts stay full on a balanced tier (parts: cars, parking, people, facades)
export const LOD_DETAIL_DEFAULTS = Object.freeze({ HIGH: 'balanced', MEDIUM: 'balanced', LOW: 'balanced', MINIMAL: 'full' });
export const LOD_PARTS = Object.freeze(['cars', 'parking', 'people', 'facades']);
const DETAILS = ['full', 'balanced'];

function pageSearch() {
  try { return globalThis.location?.search ?? ''; } catch { return ''; }
}

export function lodDetail(tier, part, search = pageSearch()) {
  const params = new URLSearchParams(search);
  if (part && (params.get('lodFull') ?? '').split(',').includes(part)) return 'full';
  const fallback = LOD_DETAIL_DEFAULTS[tier] ?? 'full';
  const value = params.get('lodDetail');
  if (!value) return fallback;
  if (DETAILS.includes(value)) return value;
  const entry = value.split(',').map(item => item.split(':')).find(([name]) => name?.toUpperCase() === tier);
  return DETAILS.includes(entry?.[1]) ? entry[1] : fallback;
}

// A tier table with the balanced overrides merged into the tiers that run balanced for `part`.
export function withLODDetail(full, balanced, part, search = pageSearch()) {
  return Object.freeze(Object.fromEntries(Object.entries(full).map(([tier, values]) =>
    [tier, Object.freeze(lodDetail(tier, part, search) === 'balanced' && balanced[tier] ? { ...values, ...balanced[tier] } : values)])));
}
