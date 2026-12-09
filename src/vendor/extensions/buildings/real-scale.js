// The real-size profile of the building kit (R7-3): every dimension a real-scale descriptor is built to, with the range
// it must stay inside and where the number comes from. Engine-free and pure. The legacy generators (generators.js) are
// untouched: a real archetype is a separate catalog entry with `profile: 'real'` (real-catalog.js), so the toy-scale city
// that milestone 0.3 ships keeps the same descriptors bit for bit.
//
// Units are metres, y up, lot space (x across, +z faces the street). The numbers mirror the sourced table in OpenCity's
// docs/research/R7_CITY_SCALE.md (CITY_SCALE.real); the kit repeats them because a GameSystems kit cannot import a game.

export const REAL_PROFILE_SCHEMA = 'gamesystems.building-real.v1';
export const FACADE_SPEC_SCHEMA = 'gamesystems.facade-spec.v1';

/** The player's capsule (OpenCity `player.js`): what every enterable door and corridor has to admit. */
export const PLAYER = Object.freeze({ height: 1.76, radius: 0.34 });

/**
 * How much of a building a player can enter (R7 §3.4). A descriptor carries one of these as `enterable`:
 *  - `full`     tier A: cells, portals, doors, staff spots (a business, a garage, a safehouse);
 *  - `lobby`    tier B: a lobby behind the doors, the rest of the building sealed;
 *  - `exterior` tier C: facade and massing only; doors are trim.
 */
export const ENTERABLE = Object.freeze({ full: 'full', lobby: 'lobby', exterior: 'exterior' });
export const ENTERABLE_TIERS = Object.freeze(['full', 'lobby', 'exterior']);

/** Floor-to-floor heights in metres (CTBUH: office 3.9, residential and hotel 3.1, mixed 3.5; SPUR and codes: retail ground floors 4.6-6.1). */
export const STOREY = Object.freeze({
  residential: 3.1, office: 3.9, mixed: 3.5, retailGround: 5.0, lobby: 5.5, parking: 3.2, warehouseClear: 9.75,
  house: 2.9, store: 4.5,
});

/**
 * The ranges a real descriptor is tested against: [min, max]. `source` says where the range comes from.
 * Heights are floor to floor unless noted.
 */
export const RANGES = Object.freeze({
  retailGround: { range: [4.5, 6.1], source: 'SPUR: 15-18 ft good practice, 20 ft advocated; codes 12 ft clear to 15 ft floor to floor' },
  upperStorey: { range: [3.0, 4.0], source: 'CTBUH: residential 3.1, hotel 3.1, mixed 3.5, office 3.9' },
  lobbyStorey: { range: [4.5, 7.0], source: 'CTBUH height calculator: tower lobbies, 5.5 m typical' },
  parkingStorey: { range: [2.9, 3.7], source: 'parking structures: 10-12 ft floor to floor, 2.1 m minimum clear, 2.44 m for vans' },
  warehouseClear: { range: [9.0, 12.2], source: 'modern distribution sheds: 9-12 m clear (30-40 ft)' },
  houseStorey: { range: [2.6, 3.4], source: 'single-storey house: 8-9 ft ceiling plus floor structure' },
  convenienceStore: { range: [250, 320], source: 'NACS 2023 average 3,041 sq ft = 283 m2' },
  supermarket: { range: [3000, 5000], source: 'FMI 2024 average 42,453 sq ft = 3,944 m2; older medians 4,400 m2' },
  house: { range: [190, 240], source: 'Census CHARS 2023: median new single-family home 2,286 sq ft = 212 m2' },
  houseLot: { range: [700, 900], source: 'NAHB 2024-2025: median new-home lot 8,400-8,543 sq ft = 780-794 m2' },
  inlineBayWidth: { range: [7.5, 9.0], source: 'inline suites 25-30 ft wide' },
  inlineBayDepth: { range: [15.0, 21.0], source: 'MIT retail dimensions: shops 40-70 ft deep' },
  officeFloor: { range: [2300, 2600], source: 'ULI Pillars of Design: 25,000-28,000 sq ft floor plate' },
  coreToGlass: { range: [12.8, 14.3], source: 'ULI: core to glass 42-47 ft' },
  apartmentDepth: { range: [18.0, 22.0], source: 'double-loaded corridor apartments, 18-20 m deep' },
  parkingModule: { range: [36.0, 37.2], source: 'two 18.3 m (60 ft) double-loaded bays: 2 x (5.5 stall + 7.3 aisle + 5.5 stall)' },
  stall: { range: [2.6, 3.0], source: '9 x 18 ft stall: 2.7 x 5.5 m (U. Idaho; North Salt Lake code)' },
  aisle: { range: [6.7, 7.9], source: '22-26 ft two-way aisle at 90 degrees' },
  warehouseWidth: { range: [60, 120], source: 'distribution sheds 60-120 m (R7 §2; common practice, not sourced further)' },
  warehouseDepth: { range: [100, 200], source: 'distribution sheds 100-200 m' },
  gasLot: { range: [[45, 55], [40, 50]], source: 'R7 §3.3: gas station lot 50 x 45 m' },
  motelLot: { range: [[55, 65], [40, 50]], source: 'R7 §3.3: motel lot 60 x 45 m' },
  motelRoom: { range: [[3.6, 4.8], [7.2, 9.1]], source: 'US motel rooms 12-15 ft wide, 24-30 ft deep' },
  lockupWidth: { range: [2.9, 3.7], source: 'single self-storage / lock-up garage bay 10-12 ft wide' },
  lockupDepth: { range: [5.5, 7.6], source: 'single garage 18-25 ft deep' },
  canopyClear: { range: [4.27, 5.5], source: 'fuel canopies: 14 ft minimum clear for trucks' },
});

/**
 * Openings. `size` is [width, height] in metres; `range` bounds a descriptor's use of the opening (width range, height
 * range). A door's `use` field names its row. IBC minimum clear opening is 0.81 x 2.03 m; a standard leaf is 0.91 x 2.13 m.
 */
export const DOORS = Object.freeze({
  personal: { size: [0.91, 2.13], width: [0.81, 1.07], height: [2.03, 2.44], source: 'IBC minimum clear 32 in x 80 in; standard leaf 3 ft x 7 ft' },
  residential: { size: [0.91, 2.03], width: [0.81, 1.07], height: [2.03, 2.13], source: 'residential entry and room doors 3 ft x 6 ft 8 in' },
  storefront: { size: [1.83, 2.13], width: [1.52, 2.44], height: [2.03, 2.74], source: 'storefront pair of 3 ft leaves, transom above' },
  slider: { size: [2.44, 2.44], width: [1.83, 3.05], height: [2.13, 2.74], source: 'automatic sliding entrance 6-10 ft clear' },
  lobby: { size: [2.44, 2.74], width: [1.83, 3.05], height: [2.13, 3.05], source: 'lobby entrance pair with sidelights' },
  garageSingle: { size: [2.74, 2.13], width: [2.44, 3.05], height: [2.13, 2.44], source: 'single garage door 9 x 7 ft' },
  garageDouble: { size: [4.9, 2.1], width: [4.57, 5.18], height: [2.1, 2.44], source: 'double garage door 16 x 7 ft (R7 CITY_SCALE.real.doors.garageDouble)' },
  loading: { size: [3.66, 4.27], width: [2.44, 3.66], height: [2.74, 4.27], source: 'dock door 8-12 ft x 9-14 ft' },
  vehicleGate: { size: [3.66, 2.6], width: [3.0, 7.3], height: [2.1, 4.3], source: 'parking entry lane 3.66 m with 2.1 m minimum clear height' },
  lockup: { size: [2.9, 2.4], width: [2.44, 3.05], height: [2.1, 2.74], source: 'roll-up unit door 8-10 ft x 7-8 ft' },
});

/** Windows: `size` is [width, height], `sill` the height of the bottom edge. Residential sills follow the egress rule (IRC R310: sill at most 1.12 m). */
export const WINDOWS = Object.freeze({
  residential: { size: [1.2, 1.4], width: [0.9, 1.8], height: [1.1, 1.6], sill: [0.75, 1.12], source: 'double-hung and slider windows 3-6 ft x 4-5 ft, IRC R310 egress' },
  motel: { size: [1.4, 1.25], width: [1.0, 1.8], height: [1.0, 1.6], sill: [0.75, 1.12], source: 'motel room window beside the door' },
  officeRibbon: { size: [1.5, 2.7], width: [1.2, 1.8], height: [2.0, 3.0], sill: [0.0, 1.0], source: 'curtain wall module 5 ft; vision glass over a spandrel 0.9-1.2 m' },
  storefront: { size: [3.0, 2.7], width: [1.2, 5.0], height: [2.2, 3.4], sill: [0.0, 0.6], source: 'storefront glazing: stall riser 0.3-0.6 m to a 2.5-3.2 m head' },
  lobbyGlass: { size: [4.5, 4.5], width: [2.4, 8.0], height: [3.0, 6.1], sill: [0.0, 0.3], source: 'lobby curtain wall, full storey height' },
  clerestory: { size: [2.4, 0.9], width: [1.2, 4.0], height: [0.6, 1.6], sill: [3.0, 9.0], source: 'warehouse clerestory band' },
  garage: { size: [1.5, 1.0], width: [1.0, 2.0], height: [0.6, 1.4], sill: [1.0, 1.9], source: 'garage door vision panels or a small side window' },
});

/** Parking (U. Idaho, North Salt Lake): a 9 x 18 ft stall and a 22-26 ft aisle. */
export const PARKING = Object.freeze({ stall: [2.7, 5.5], aisle: 7.3, module: 18.3, structureModule: 36.6, clearHeight: 2.44 });
/** Egress widths: corridor minimum 44 in (1.12 m) in commercial occupancies, 36 in (0.91 m) in dwellings; aisles in shops 0.915 m (ADA). */
export const CORRIDOR = Object.freeze({ commercial: 1.12, dwelling: 0.91, aisle: 0.915, walkway: 1.5 });

/** Trim-sheet row ids the facade renderer (R7-4) maps to atlas rows. Only the ids are fixed here; the pictures are R7-4's. */
export const FACADE_STYLES = Object.freeze(['stucco', 'stucco-band', 'brick', 'precast', 'tilt-up', 'block-cmu', 'curtain-wall', 'metal-panel',
  'storefront-metal', 'concrete-open', 'siding']);
/** Interior-mapping room cards the facade renderer chooses from for a window (R7 §3.5). `dark` is a shut room, `none` flat glass. */
export const ROOM_CARDS = Object.freeze(['apartment', 'office', 'hotel', 'shop', 'storage', 'lobby', 'garage', 'dark', 'none']);
export const BAY_KINDS = Object.freeze(['storefront', 'entrance', 'lobby', 'window', 'ribbon', 'curtain', 'balcony', 'spandrel', 'blank',
  'garage-door', 'loading-door', 'louvre', 'screen', 'open']);

/** A regular footprint's area in square metres. */
export const area = ([width, depth]) => width * depth;
export const within = (value, [lo, hi]) => value >= lo - 1e-9 && value <= hi + 1e-9;

/** Does the 1.76 m capsule pass a clear opening `width` x `height`? (It needs the diameter plus a hand's width of play.) */
export const capsuleFits = (width, height, margin = 0.1) => width >= PLAYER.radius * 2 + margin && height >= PLAYER.height + 0.05;
