// The heaviest quality tier this machine may render, from OPENCITY_MAX_TIER (the farm runner sets it from its
// `maxTier` config). The farm only matches a job's declared tier to a runner; a smoke that sweeps every tier inside
// one job would still render HIGH on a capped runner such as Mint (15 GB RAM). Smokes pass their tier list through
// capTiers so a capped machine skips the tiers above its cap. No variable means no cap.
export const TIER_ORDER = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'];

const rank = name => TIER_ORDER.indexOf(String(name ?? '').trim().toUpperCase());

/** The cap as an upper-case tier name, or null when there is none (or the value is not a tier). */
export const maxTier = (env = process.env) => TIER_ORDER[rank(env.OPENCITY_MAX_TIER)] ?? null;

/** Whether `tier` (any case) may be rendered under the cap. */
export const tierWithinCap = (tier, env = process.env) => {
  const cap = rank(maxTier(env));
  return cap < 0 || rank(tier) < 0 || rank(tier) <= cap;
};

/** The tiers of `list` under the cap, in their order and with their spelling. */
export const capTiers = (list, env = process.env) => list.filter(tier => tierWithinCap(tier, env));
