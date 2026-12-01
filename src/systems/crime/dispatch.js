// Shared police pool. The player's wanted state always wins: incidents only get
// what is left after the larger of the player's current units and their demand.
export const CRIME_QUALITY = Object.freeze({
  HIGH: { concurrent: 2, hz: 5, spawnInner: 38, spawnOuter: 95 },
  MEDIUM: { concurrent: 1, hz: 4, spawnInner: 34, spawnOuter: 85 },
  LOW: { concurrent: 1, hz: 3, spawnInner: 30, spawnOuter: 70 },
  MINIMAL: { concurrent: 0, hz: 2, spawnInner: 28, spawnOuter: 60 },
});

export const UNITS_WANTED = Object.freeze({ carjack: 2, mugging: 1 });

export function playerDemand(stars, capacity) {
  return stars > 0 ? Math.min(capacity, stars + (stars > 2 ? 1 : 0)) : 0;
}

// incidents: [{ id, severity, createdAt, held, want }] → grants per incident and units to revoke.
export function allocateUnits({ capacity, player = {}, incidents = [] }) {
  const reserved = Math.min(capacity, Math.max(player.demand ?? 0, player.held ?? 0));
  let budget = Math.max(0, capacity - reserved);
  const order = [...incidents].sort((a, b) => (b.severity - a.severity) || (a.createdAt - b.createdAt) || a.id.localeCompare(b.id));
  const grants = new Map(), revoke = new Map();
  for (const incident of order) {
    const grant = Math.min(incident.want, budget);
    grants.set(incident.id, grant);
    budget -= grant;
    if (incident.held > grant) revoke.set(incident.id, incident.held - grant);
  }
  return { reserved, grants, revoke };
}
