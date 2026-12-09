// Original fictional business names from word lists, seeded. The deny-list keeps real brands (and names from other
// games) out even if a word list grows by accident: a generated name that contains a denied word is skipped.

const PLACE = ['Saltmarsh', 'Sawgrass', 'Heron', 'Mangrove', 'Coquina', 'Tidewater', 'Pelican', 'Cypress', 'Sunray', 'Breakwater',
  'Lantern', 'Osprey', 'Driftwood', 'Seagrape', 'Ibis', 'Bayline', 'Gulfstar', 'Coral Gate', 'Palm Hollow', 'Brindle', 'Ledger',
  'Alder', 'Wren', 'Mallow', 'Cinder', 'Tarpon', 'Sandpiper', 'Marsh Hen', 'Low Tide', 'Key Lime', 'Sunfish', 'Egret'];
const SUFFIX = {
  convenience: ['Mart', 'Corner Store', 'Quick Stop', 'Pantry'],
  fuel: ['Fuel & Go', 'Gas', 'Fuel Stop', 'Petrol'],
  'motel-office': ['Motor Inn', 'Motel', 'Court', 'Lodge'],
  parking: ['Self Park', 'Parking', 'Park & Lock'],
  'lockup-garage': ['Lock-Ups', 'Garages', 'Storage'],
  'garage-warehouse': ['Auto Store', 'Car Barn', 'Motor Vault'],
  'safehouse-garage': ['Garage'],
  'storefront-row': ['Building', 'Block', 'Commons'],
  'fast-food': ['Grill', 'Burger Stand', 'Fry Shack'], cafe: ['Coffee', 'Café', 'Roasters'], bakery: ['Bakery', 'Bakehouse'],
  pizza: ['Pizza', 'Slice House'], diner: ['Diner', 'Lunch Counter'], supermarket: ['Grocers', 'Market', 'Food Hall'],
  liquor: ['Liquors', 'Bottle Shop'], pharmacy: ['Pharmacy', 'Drugs'], hardware: ['Hardware', 'Supply'],
  electronics: ['Electronics', 'Circuit Shop'], phone: ['Phones', 'Mobile'], 'car-dealer': ['Motors', 'Auto Sales'],
  'bike-shop': ['Cycles', 'Bike Works'], laundromat: ['Laundry', 'Wash & Fold'], 'dry-cleaner': ['Cleaners', 'Press'],
  'nail-salon': ['Nails', 'Beauty Bar'], barber: ['Barbers', 'Cuts'], clothing: ['Outfitters', 'Threads', 'Clothing'],
  tattoo: ['Tattoo', 'Ink'], 'pet-store': ['Pets', 'Pet Supply'], pawn: ['Pawn', 'Loan & Pawn'], 'gun-store': ['Arms', 'Range & Supply'],
  bank: ['Savings', 'Credit Union', 'Trust'], 'post-office': ['Post Office'], hotel: ['Hotel', 'Inn'], bar: ['Tavern', 'Bar', 'Lounge'],
  nightclub: ['Club', 'Nights'], cinema: ['Cinema', 'Pictures'], arcade: ['Arcade', 'Game Room'], bowling: ['Lanes', 'Bowl'],
  gym: ['Gym', 'Fitness'], 'car-wash': ['Car Wash', 'Suds'], 'self-storage': ['Storage', 'Self Store'], 'mod-shop': ['Customs', 'Speed Shop'],
  // Real-size families (R7-3).
  tower: ['Tower', 'Plaza', 'Centre'], 'apartment-block': ['Residences', 'Apartments', 'Flats'], 'strip-centre': ['Plaza', 'Shops', 'Village'],
  house: ['House'], warehouse: ['Logistics', 'Freight', 'Distribution', 'Supply'],
};
/** Lowercase fragments that must never appear in a generated name: real brands and other games' businesses. */
export const DENIED = Object.freeze(['shell', 'exxon', 'mobil', 'chevron', 'marathon', 'sunoco', 'texaco', 'citgo', 'wawa', 'eleven',
  'circle k', 'speedway', 'racetrac', 'holiday inn', 'motel 6', 'super 8', 'days inn', 'best western', 'publix', 'walmart', 'target',
  'cvs', 'walgreens', 'mcdonald', 'burger king', 'wendy', 'taco bell', 'starbucks', 'dunkin', 'subway', 'pizza hut', 'domino',
  'kfc', 'home depot', 'lowe', 'best buy', 'autozone', 'hertz', 'ammu', '24/7', 'ltd gasoline', 'xero', 'globe oil', 'vice', 'leonida',
  'los santos', 'pink cage', 'cluckin', 'burger shot', 'bean machine', 'up-n-atom', 'well stacked', 'binco', 'suburban', 'ponsonby',
  'los pollos', 'lucky plucker', 'cool beans', 'tool shed', 'tw@']);

export const isAllowed = name => !DENIED.some(word => name.toLowerCase().includes(word));

/** A seeded namer. `random` is a () => [0, 1) source; names never repeat within one namer while lists last. */
export function createNamer(random) {
  if (typeof random !== 'function') throw new TypeError('createNamer needs a random() source');
  const used = new Set(), places = new Set();
  return {
    name(type) {
      const suffixes = SUFFIX[type] ?? ['Company'];
      for (let attempt = 0; attempt < 64; attempt++) {
        // A place word is reused only once the draws keep landing on used ones, so a city reads varied.
        const place = PLACE[Math.floor(random() * PLACE.length)];
        if (attempt < 48 && places.has(place)) continue;
        const name = `${place} ${suffixes[Math.floor(random() * suffixes.length)]}`;
        if (!used.has(name) && isAllowed(name)) { used.add(name); places.add(place); return name; }
      }
      for (const place of PLACE) for (const suffix of suffixes) {
        const name = `${place} ${suffix}`;
        if (!used.has(name) && isAllowed(name)) { used.add(name); return name; }
      }
      throw new Error(`Out of names for ${type}`);
    },
  };
}

/** mulberry32: small seeded random source for hosts and tests. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
