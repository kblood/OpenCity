// Building archetypes and business types as data. Engine-free. Nothing here names a real business, brand or place.

/** Every business type a shell can host (the binder, e.g. a game's shops lane, gives each its function). */
export const BUSINESS_TYPES = Object.freeze([
  'convenience', 'fuel', 'fast-food', 'cafe', 'bakery', 'pizza', 'diner', 'food-truck', 'supermarket', 'liquor', 'pharmacy',
  'hardware', 'electronics', 'phone', 'car-dealer', 'bike-shop', 'laundromat', 'dry-cleaner', 'nail-salon', 'barber',
  'clothing', 'tattoo', 'pet-store', 'pawn', 'gun-store', 'bank', 'post-office', 'hotel', 'motel-office', 'bar', 'nightclub',
  'cinema', 'arcade', 'bowling', 'gym', 'car-wash', 'self-storage', 'mod-shop', 'parking',
]);

/**
 * Default trading hours per business type (the binder, e.g. the business extension, owns the truth). `always` means 24
 * hours; `close` below `open` crosses midnight (the business extension's convention, 0–24).
 */
export const DEFAULT_HOURS = Object.freeze({
  convenience: { always: true }, fuel: { always: true }, 'motel-office': { always: true }, parking: { always: true },
  'fast-food': { open: 6, close: 1 }, cafe: { open: 6, close: 18 }, bakery: { open: 6, close: 15 }, pizza: { open: 11, close: 24 },
  diner: { always: true }, bar: { open: 16, close: 2 }, nightclub: { open: 21, close: 4 }, 'car-wash': { open: 7, close: 21 },
  gym: { open: 5, close: 23 }, bank: { open: 9, close: 17 }, 'post-office': { open: 8, close: 18 },
});
export const hoursFor = type => DEFAULT_HOURS[type] ?? { open: 9, close: 21 };

/** Light groups: how a group's level follows darkness (0 day … 1 night) and the open state. */
export const LIGHT_KINDS = Object.freeze({
  sign: { day: 0, night: 1, closed: 0.12 },       // neon and light boxes: on at night while trading, a faint glow when shut
  canopy: { day: 0.15, night: 1, closed: 1 },     // forecourt canopies and deck lights: night lighting, not tied to trade
  interior: { day: 0.55, night: 1, closed: 0 },   // ceiling panels: on while trading
  shop: { day: 0.55, night: 1, closed: 0.2 },     // a shop's ceiling panels: on while trading, a few night lights when shut
  fascia: { day: 0, night: 1, closed: 0.85 },     // a shop's name sign: lit through the evening, trading or not
  open: { day: 0.5, night: 1, closed: 0 },        // an OPEN placard: lit only while trading
  walkway: { day: 0, night: 1, closed: 1 },
  pool: { day: 0.1, night: 1, closed: 1 },
  window: { day: 0, night: 0.85, closed: 0.85 },  // residential windows: a resident's light at night
});

/** Garage kinds a shell may declare (they map onto the garages extension). */
export const GARAGE_SHELLS = Object.freeze({ 'safehouse-garage': 'safehouse', 'lockup-garage': 'lockup', 'garage-warehouse': 'warehouse',
  'motel': 'lot', 'boathouse': 'boathouse', 'hangar': 'hangar', 'helipad': 'helipad' });

/**
 * Archetypes. `family` names the generator; `lot` is the footprint the generator expects (metres, x by z, +z faces
 * the street); `businesses` the unit types it hosts; `naming` the name list it draws from; `tiers` what each quality tier keeps (detail radius in metres,
 * NPC spots per building). Later families (storefront, big box, roadside, civic, …) add entries here.
 */
export const ARCHETYPES = Object.freeze({
  'gas-station': { family: 'gas-station', category: 'commercial', lot: [30, 30], businesses: ['convenience', 'fuel'], naming: 'fuel', label: 'Gas station with store' },
  'motel': { family: 'motel', category: 'homes', lot: [30, 30], businesses: ['motel-office'], naming: 'motel-office', label: 'Two-storey motel with pool' },
  'parking-garage': { family: 'parking-garage', category: 'leisure', lot: [30, 30], businesses: ['parking'], naming: 'parking', label: 'Public parking garage' },
  'lockup-garage': { family: 'lockup-garage', category: 'garages', lot: [13.5, 9], businesses: [], naming: 'lockup-garage', label: 'Lock-up garage row' },
  'garage-warehouse': { family: 'garage-warehouse', category: 'garages', lot: [16, 15], businesses: [], naming: 'garage-warehouse', label: 'Warehouse garage' },
  'safehouse-garage': { family: 'safehouse-garage', category: 'garages', lot: [14, 14], businesses: [], naming: 'safehouse-garage', label: 'Safehouse with garage' },
  'storefront-row': { family: 'storefront', category: 'commercial', lot: [29, 19.8], naming: 'storefront-row', label: 'Row of storefront units',
    businesses: ['convenience', 'cafe', 'bakery', 'pizza', 'fast-food', 'liquor', 'pharmacy', 'hardware', 'electronics', 'phone', 'bike-shop',
      'laundromat', 'dry-cleaner', 'nail-salon', 'barber', 'clothing', 'tattoo', 'pet-store', 'pawn', 'gun-store', 'post-office', 'bar'] },
});

export const TIER_RULES = Object.freeze({
  high: { detailRadius: 230, signRadius: 260, npcPerBuilding: 3, activeCells: 6, panes: true },
  mid: { detailRadius: 160, signRadius: 200, npcPerBuilding: 2, activeCells: 4, panes: true },
  low: { detailRadius: 110, signRadius: 140, npcPerBuilding: 1, activeCells: 2, panes: true },
  minimal: { detailRadius: 75, signRadius: 90, npcPerBuilding: 1, activeCells: 1, panes: true },
});
