// R7 step 0: the city's dimensions in one table (docs/research/R7_CITY_SCALE.md).
//
// `legacy` is what the generators build today, moved here unchanged: generate.js, expanded.js and lane-graph.js read it,
// so the city is bit-for-bit the same as before (tests/city-scale.test.js). `real` is the target the R7 lanes build to:
// real US and Florida street cross-sections, block lengths, storey heights and footprints, each with its source in the
// R7 report. Nothing reads `real` yet; R7-1 (street and block generator) is its first reader.
//
// Units are metres and metres per second. A cross-section lists its strips from one property line to the other, so its
// right-of-way (ROW) is the sum and nothing has to be kept in step by hand.

const freezeDeep = value => {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freezeDeep(item);
    Object.freeze(value);
  }
  return value;
};

/** Today's toy-scale city: a 48 m grid of 36 m islands (see the R7 measurement table). */
export const LEGACY_SCALE = freezeDeep({
  id: 'legacy',
  // pitch: road centre to road centre; roadWidth: kerb to kerb; sidewalk: the band inside each island; curb: kerb height;
  // chunkSize: blocks per tile side (2 x 48 m = the 96 m tile the world-layout adapter maps one to one).
  grid: { blocks: 6, pitch: 48, roadWidth: 12, sidewalk: 2.45, curb: 0.16, chunkSize: 2 },
  // Rings of district blocks around the 6 x 6 downtown core (expanded.js).
  expansion: { west: 2, east: 2, north: 2, south: 2 },
  lanes: {
    // One lane each way; its centre line is this share of the road width off the axis (12 m road: 3 m).
    centreShare: 0.25,
    speed: { arterial: 13.9, local: 8.3, feeder: 11.1, turn: 5 },
  },
  // Downtown plots: four per island, each building a share of its plot quadrant, height in metres before the district boost.
  downtown: {
    footprint: { min: 0.65, range: 0.3 },
    height: { base: 6, range: 11, tall: 24 },
    boost: { min: 1.1, range: 0.65 },
  },
});

/** One strip of a street cross-section. */
const strip = (kind, width) => ({ kind, width });
const side = ({ sidewalk, verge = 0, bike = 0, parking = 0 }) => [
  strip('sidewalk', sidewalk), ...(verge ? [strip('verge', verge)] : []), ...(bike ? [strip('bike', bike)] : []),
  ...(parking ? [strip('parking', parking)] : []),
];
const mirror = list => [...list].reverse();
const lanes = (count, width) => Array.from({ length: count }, () => strip('lane', width));

/** The R7 target: real dimensions for an original Florida-like city. */
export const REAL_SCALE = freezeDeep({
  id: 'real',
  // Lane widths: AASHTO allows 3.0–3.6 m on urban arterials (FHWA); FDOT wants 3.66 m on undivided two-lane roads.
  lane: { highway: 3.66, arterial: 3.35, collector: 3.35, local: 3.05, turn: 3.05, parking: 2.4, bike: 1.5 },
  // Cross-sections, property line to property line. Speeds are the posted limit the lane graph uses.
  streets: {
    arterial: {
      strips: [...side({ sidewalk: 3.0, verge: 1.5, bike: 1.5 }), ...lanes(2, 3.35), strip('median', 4.9),
        ...lanes(2, 3.35), ...mirror(side({ sidewalk: 3.0, verge: 1.5, bike: 1.5 }))],
      lanesPerDirection: 2, speed: 17.9,
    },
    downtown: {
      strips: [...side({ sidewalk: 3.7, parking: 2.4 }), ...lanes(2, 3.35), ...mirror(side({ sidewalk: 3.7, parking: 2.4 }))],
      lanesPerDirection: 1, speed: 11.2,
    },
    collector: {
      strips: [...side({ sidewalk: 2.4, verge: 1.2, parking: 2.4 }), strip('lane', 3.35), strip('turn', 3.05),
        strip('lane', 3.35), ...mirror(side({ sidewalk: 2.4, verge: 1.2, parking: 2.4 }))],
      lanesPerDirection: 1, speed: 13.4,
    },
    local: {
      strips: [...side({ sidewalk: 1.5, verge: 1.8 }), ...lanes(2, 3.05), strip('parking', 2.1),
        ...mirror(side({ sidewalk: 1.5, verge: 1.8 }))],
      lanesPerDirection: 1, speed: 11.2,
    },
    alley: { strips: [strip('lane', 6.1)], lanesPerDirection: 0.5, speed: 6.7 },
  },
  // Spacing of the macro network. Real Miami-Dade: section-line arterials every 1,609 m, half-section collectors between.
  // The game compresses the distance between districts by half, never the size of what stands in them.
  network: { arterialSpacing: 800, collectorSpacing: 400 },
  // Block faces (inside the right-of-way), [short, long] in metres, and the street class that bounds them.
  districts: {
    downtown: { block: [90, 120], street: 'downtown', alley: false, storeys: [6, 40] },
    midrise: { block: [80, 160], street: 'downtown', alley: true, storeys: [4, 8] },
    corridor: { block: [120, 250], street: 'collector', frontageDepth: [60, 120], storeys: [1, 2] },
    suburb: { block: [75, 230], street: 'local', lot: [21, 37], storeys: [1, 2] },
    industrial: { block: [200, 300], street: 'collector', storeys: [1, 2] },
  },
  // Floor-to-floor heights (CTBUH: office 3.9, residential 3.1, mixed 3.5; retail ground floors 4.6–6.1 m).
  storey: { residential: 3.1, office: 3.9, mixed: 3.5, retailGround: 5.0, lobby: 5.5, parking: 3.2, warehouseClear: 9.75 },
  // Gross footprints in square metres (NACS, FMI, Census, ULI) and plan sizes [width, depth] in metres.
  footprint: {
    convenience: 280, supermarket: 4000, inlineShopBay: [7.5, 21], fastFood: 280, house: 210, officeFloor: [1600, 2500],
    apartmentDepth: 20, warehouse: [60, 120],
  },
  lots: { gasStation: [50, 45], fastFood: [40, 55], house: [21, 37], parkingGarage: [60, 90], motel: [60, 45] },
  // Openings: IBC minimum clear 0.81 x 2.03 m; standard leaves below.
  doors: { personal: [0.91, 2.13], residential: [0.91, 2.03], storefrontPair: [1.83, 2.13], garageDouble: [4.9, 2.1],
    loading: [3.66, 4.27] },
  parking: { stall: [2.7, 5.5], aisle: 7.3 },
  // ISO 668 freight containers: 40 ft and 20 ft boxes.
  containers: { long: [2.44, 2.59, 12.19], short: [2.44, 2.59, 6.06] },
  // Tiles grow with the blocks: 192 m tiles, four to a 768 m world-layout cell (R7 §3.5).
  tile: 192,
});

// R7-7a: the share of ambient traffic spawns each road class draws on the real profile (arterial 1: the through roads carry the flow).
export const REAL_TRAFFIC_WEIGHTS = Object.freeze({ arterial: 1, downtown: 0.75, collector: 0.6, local: 0.3 });

export const CITY_SCALE = Object.freeze({ legacy: LEGACY_SCALE, real: REAL_SCALE });

/** Right-of-way of a street class: the sum of its strips. */
export function rightOfWay(street) {
  return Math.round(street.strips.reduce((sum, { width }) => sum + width, 0) * 100) / 100;
}

/** Kerb-to-kerb width: the strips between the two kerbs (everything but sidewalks and verges). */
export function kerbToKerb(street) {
  const inside = street.strips.filter(({ kind }) => kind !== 'sidewalk' && kind !== 'verge');
  return Math.round(inside.reduce((sum, { width }) => sum + width, 0) * 100) / 100;
}
