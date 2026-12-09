// R7-6: slot requests for the real city (?world=real).
//
// Legacy hard-codes where things stand: B9 `SITES` names a lot by [row, column] and an offset in the 96 m grid, B10 `LOT_PLAN`
// names a plot quadrant, and C8's economy origins sit at fixed offsets from the plaza block. None of that means anything on
// R7's blocks. In the real city each of them is a REQUEST ("a gas station in the corridor", "a diner on the high street") that
// the generator resolves against the lots and business slots it actually built, and the answer is recorded by id:
//
//   SITE_REQUESTS      the B9 sites: plaza row, gas station, motel, parking garage, lock-ups. Resolved to a placed site.
//   BUSINESS_REQUESTS  the B10 LOT_PLAN entries. Resolved to a business slot of a placed site (a real gas-station store, a strip
//                      centre pharmacy, a high-street unit) or reported unresolved.
//   PLAZA              the plaza row: unit widths and ids (the economy's market, armory, outfitter and barber).
//
// Everything here is pure (no three.js) so the tests and the generator share it.
import { LOT_PLAN } from '../business/lots.js';

/** The B9 sites as requests. `reference` orders candidates (nearest first); `district` is a real district id. */
export const SITE_REQUESTS = Object.freeze([
  { id: 'plaza-row', archetype: 'storefront-row', district: 'downtown', role: 'plaza' },
  { id: 'high-street', archetype: 'storefront-row', district: 'downtown', role: 'high-street' },
  { id: 'heron-fuel', archetype: 'gas-station-real', district: 'corridor', reference: [-90, -120] },
  { id: 'sawgrass-motel', archetype: 'motel-real', district: 'corridor', reference: [-90, -190] },
  { id: 'ledger-parking', archetype: 'parking-garage-real', district: 'downtown', reference: [250, 330] },
  { id: 'cinder-lockups', archetype: 'lockup-row-real', district: 'corridor', reference: [-90, -190] },
  // R7-6b: the sites the plaza fixtures stood in for, and the garage B9 lays in the industrial district.
  { id: 'service-row', archetype: 'storefront-row', district: 'downtown', role: 'service' },
  { id: 'wren-garage', archetype: 'safehouse-garage', district: 'downtown', reference: [250, 330] },
  { id: 'cinder-warehouse', archetype: 'garage-warehouse', district: 'corridor', reference: [-90, -190] },
]);

/**
 * The plaza row (the market, armory, outfitter and barber, left to right in lot space; the row faces the plaza to world -z).
 * Widths are real frontages (a 20 m market at 18 m deep is 355 m2 inside: R7 §3.3 wants 250 to 400), the armory and the
 * outfitter 16 m, the barber 12 m.
 */
export const PLAZA = Object.freeze({
  depth: 18, canopy: 1.5,
  units: Object.freeze([
    { id: 'armory', type: 'gun-store', width: 16, name: 'Latch & Lead', accent: '#5b3e31', counter: 1.03 },
    { id: 'barber', type: 'barber', width: 12, name: 'Brass Comb Barbers', accent: '#2f5a6e', fitting: true },
    { id: 'store', type: 'convenience', width: 20, name: 'Wren Corner Market', accent: '#3f7a6c', counter: 0 },
    { id: 'outfitter', type: 'clothing', width: 16, name: 'Thread & Tack', accent: '#5a4a6a', fitting: true },
  ]),
});

/** Distance from the economy origin (the counter line of the C8 shops) to the row's street face. Legacy value (plazaRowUnits). */
export const ORIGIN_BEHIND_FACE = 3.4;

/** The lot-space lines of a row of units laid left to right and centred on the lot. */
export function rowLines(widths) {
  const total = widths.reduce((a, b) => a + b, 0);
  const lines = [-total / 2];
  for (const w of widths) lines.push(lines.at(-1) + w);
  return lines;
}

/** LOT_PLAN entries that no real family builds a unit for; they become units of the high-street row. */
const HIGH_STREET_TYPES = new Set(['diner', 'bank', 'liquor', 'pawn', 'electronics', 'pizza', 'fast-food']);
export const HIGH_STREET = Object.freeze({
  depth: 16, canopy: 1.5, unitWidth: 11,
  units: Object.freeze(LOT_PLAN.filter(entry => HIGH_STREET_TYPES.has(entry.type))
    .map(entry => Object.freeze({ id: entry.id, type: entry.type, name: entry.name, accent: entry.color, request: entry.id }))),
});

/**
 * R7-6b: the service row. The respray bay and the police station were fixtures on the plaza paving; here each is a unit of a
 * storefront row (`type` is not a shop type, so B10 leaves them to the economy). The economy's origin for each is on the street
 * side of its unit, `OUT` metres past the face.
 */
export const SERVICE_ROW = Object.freeze({
  depth: 16, canopy: 1.5, unitWidth: 14, out: 2.2,
  units: Object.freeze([
    { id: 'respray', type: 'auto-service', name: 'Slant Motor Works', accent: '#346052' },
    { id: 'station', type: 'police', name: 'Wren Police Station', accent: '#325650' },
  ]),
});

/** The B10 LOT_PLAN as requests: what business, how it is served, and the real family that is asked for it. */
export const BUSINESS_REQUESTS = Object.freeze(LOT_PLAN.map(entry => Object.freeze({
  id: entry.id, type: entry.type, name: entry.name, district: 'any',
  from: HIGH_STREET_TYPES.has(entry.type) ? 'high-street' : 'family',
})));

const sq = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

/**
 * Resolves the site requests against placed sites. A site is `{ id, site: { archetype, district }, lot: { x, z } }`. Each request
 * takes the unclaimed site of its archetype and district nearest its `reference` (the lowest id when it has none). Returns
 * `{ resolved: { requestId: siteId }, unresolved: [requestId] }`; a site answers one request.
 */
export function resolveSiteRequests(sites, requests = SITE_REQUESTS) {
  const taken = new Set(), resolved = {}, unresolved = [];
  for (const request of requests) {
    if (request.role) continue;                                           // role requests are laid out by the generator itself
    const candidates = sites.filter(s => s.site.archetype === request.archetype && s.site.district === request.district && !taken.has(s.id));
    candidates.sort((a, b) => (request.reference ? sq([a.lot.x, a.lot.z], request.reference) - sq([b.lot.x, b.lot.z], request.reference) : 0) || (a.id < b.id ? -1 : 1));
    if (!candidates.length) { unresolved.push(request.id); continue; }
    taken.add(candidates[0].id);
    resolved[request.id] = candidates[0].id;
  }
  return { resolved, unresolved };
}

/** Business types the kit has a definition for; a slot of any other type (parking, motel office) is B9's, not B10's. */
export const SHOP_TYPES = new Set(['convenience', 'fuel', 'supermarket', 'liquor', 'pharmacy', 'hardware', 'electronics', 'phone', 'pawn', 'bakery',
  'fast-food', 'diner', 'cafe', 'pizza', 'food-truck', 'bar', 'bank', 'car-wash']);

/** Every business slot a placed site offers B10: not a plaza kiosk (the economy runs those) and of a type the kit knows. */
export const registrableSlots = sites => sites.flatMap(site => (site.businesses ?? []).filter(slot => !slot.kiosk && SHOP_TYPES.has(slot.type)));

/**
 * Resolves the LOT_PLAN requests to business slots. A request takes the first free slot of its type, in site order (the city
 * is deterministic, so is the answer). Returns `{ resolved: { requestId: slotId }, unresolved: [{ id, why }] }`.
 */
export function resolveBusinessRequests(sites, requests = BUSINESS_REQUESTS) {
  const slots = registrableSlots(sites), taken = new Set(), resolved = {}, unresolved = [], fuelCourts = new Set();
  for (const request of requests) {
    // R7-8b: a request for anything but fuel prefers a slot outside the building of a fuel request already answered. Nearly every real convenience
    // store is a fuel court's shop, so "the corner store" used to be gas-1's own store: one building answering both, which a stick-up and a pump
    // fire test then fought over. It still falls back to the shared building when no other slot of the type exists.
    const free = slots.filter(s => s.type === request.type && !taken.has(s.id));
    const slot = request.type === 'fuel' ? free[0] : free.find(s => !fuelCourts.has(s.building)) ?? free[0];
    if (!slot) { unresolved.push({ id: request.id, why: `no ${request.type} slot` }); continue; }
    taken.add(slot.id);
    if (slot.type === 'fuel') fuelCourts.add(slot.building);
    resolved[request.id] = slot.id;
  }
  return { resolved, unresolved };
}
