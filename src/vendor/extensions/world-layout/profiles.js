// Street cross-sections and district profiles: the generic, sourced half of OpenCity's R7 `REAL_SCALE` table
// (docs/research/R7_CITY_SCALE.md §2 to §3.3), moved here so any city game can use it. Games keep only their own
// profile (names, storeys, building footprints, speeds they tune) and pass a district profile of their own to
// `layoutDistrict` when these do not fit.
//
// Units are metres and metres per second. A cross-section lists its strips from the left property line to the right one,
// seen along the street's direction of travel on a top-down map with north (-z) up, so its right-of-way (ROW) is the sum
// of the strips and nothing has to be kept in step by hand. Everything is deep-frozen.

const freezeDeep = value => {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freezeDeep(item);
    Object.freeze(value);
  }
  return value;
};

/** Where the numbers come from. Profiles name their sources by key. */
export const SOURCES = freezeDeep({
  fhwaLane: { title: 'FHWA, lane width', url: 'https://www.fhwa.dot.gov/planning/css/resources/lanewidth' },
  fdotFdm210: { title: 'FDOT Design Manual 210, arterials and collectors (2021)', url: 'https://fdotwww.blob.core.windows.net/sitefinity/docs/default-source/roadway/fdm/2021/2021fdm210arterialscollectors.pdf' },
  miamiDadeGrid: { title: 'Miami-Dade TPO arterial grid study (2007)', url: 'https://www.miamidadetpo.org/library/archives/mdtpo-arterial-grid-analysis-study-executive-summary-2007-archived.pdf' },
  nactoSidewalk: { title: 'NACTO, sidewalk design', url: 'https://nacto.org/publication/urban-street-design-guide/street-design-elements/sidewalks/sidewalk-design/' },
  psrcSidewalk: { title: 'PSRC, sidewalk widths', url: 'https://psrc.org/media/7877' },
  uliPortland: { title: 'ULI, Portland small blocks (61 m blocks, 18 m ROW)', url: 'https://urbanland.uli.org/planning-design/northwestern-small-blocks-history-rationale-behind-urban-model?submitted=true' },
  cityBlock: { title: 'Wikipedia, City block (Chicago 100 x 200 m, Manhattan 80 x 274 m)', url: 'https://en.wikipedia.org/wiki/City_block' },
  millardBall: { title: 'Millard-Ball, the width and value of residential streets (JAPA 2021): 17 to 21 % of urban land is street', url: 'https://informahealthcare.com/doi/full/10.1080/01944363.2021.1903973' },
  nahbLots: { title: 'NAHB, median new-home lot 780 to 794 m2', url: 'https://www.nahb.org/blog/2024/07/share-smaller-lots-reaches-new-high' },
  uliOffice: { title: 'ULI, office design: floor plates 2,300 to 2,600 m2', url: 'https://urbanland.uli.org/office/pillars-of-design' },
  matthewsStrip: { title: 'Matthews, strip centres (shops 12 to 21 m deep, grocery 30 to 37 m)', url: 'https://www.matthews.com/market_insights/exploring-undefined-territory-strip-retail-centers' },
  spurGround: { title: 'SPUR, designing the ground level', url: 'https://www.spur.org/publications/article/2014-06-03/designing-ground-level' },
  idahoParking: { title: 'University of Idaho, parking stall layout', url: 'https://www.webpages.uidaho.edu/niatt_labmanual/chapters/parkinglotdesign/theoryandconcepts/ParkingStallLayoutConsiderations.htm' },
  r7: { title: 'OpenCity R7 report, realistic city scale (the choices between the sources)', url: 'docs/research/R7_CITY_SCALE.md in OpenCity' },
});

/** The block sizes real US grids span, in metres: Portland's 61 m blocks to Manhattan's 274 m, industrial up to 320 m. */
export const BLOCK_LIMITS = freezeDeep({ min: 61, max: 320, sources: ['uliPortland', 'cityBlock', 'r7'] });

/** Street share of urban land: 17 to 21 % in US counties, 13 to 30 % in post-war estimates; R7 plans 16 to 29 %. */
export const ROW_SHARE_RANGE = freezeDeep({ min: 0.16, max: 0.29, sources: ['millardBall', 'r7'] });

/** Lane and strip widths, metres. AASHTO allows 3.0 to 3.6 m on urban arterials; FDOT wants 3.66 m on undivided two-lane roads. */
export const LANE_WIDTHS = freezeDeep({
  highway: 3.66, arterial: 3.35, collector: 3.35, local: 3.05, turn: 3.05, parking: 2.4, bike: 1.5,
  sources: ['fhwaLane', 'fdotFdm210'],
});

const strip = (kind, width) => ({ kind, width });
const side = ({ sidewalk, verge = 0, bike = 0, parking = 0 }) => [
  strip('sidewalk', sidewalk), ...(verge ? [strip('verge', verge)] : []), ...(bike ? [strip('bike', bike)] : []),
  ...(parking ? [strip('parking', parking)] : []),
];
const mirror = list => [...list].reverse();
const lanes = (count, width) => Array.from({ length: count }, () => strip('lane', width));

/**
 * Cross-sections, left property line to right property line. `speed` is the posted limit in m/s. `lanesPerDirection` is
 * what the profile intends; `buildStreet` counts it again from the strips and a test keeps the two equal.
 */
export const STREET_PROFILES = freezeDeep({
  arterial: {
    label: 'Arterial', speed: 17.9, lanesPerDirection: 2,
    strips: [...side({ sidewalk: 3.0, verge: 1.5, bike: 1.5 }), ...lanes(2, 3.35), strip('median', 4.9),
      ...lanes(2, 3.35), ...mirror(side({ sidewalk: 3.0, verge: 1.5, bike: 1.5 }))],
    sources: ['fhwaLane', 'fdotFdm210', 'miamiDadeGrid', 'nactoSidewalk', 'r7'],
    note: '30.3 m ROW (a 3 + 3 lane variant is about 37 m, inside Miami-Dade 40 m). Signals; median openings only at collectors.',
  },
  downtown: {
    label: 'Downtown street', speed: 11.2, lanesPerDirection: 1,
    strips: [...side({ sidewalk: 3.7, parking: 2.4 }), ...lanes(2, 3.35), ...mirror(side({ sidewalk: 3.7, parking: 2.4 }))],
    sources: ['nactoSidewalk', 'psrcSidewalk', 'uliPortland', 'r7'],
    note: '18.9 m ROW; Portland ROW is 18.3 m. Sidewalks 2.4 to 3.7 m downtown (NACTO).',
  },
  collector: {
    label: 'Collector', speed: 13.4, lanesPerDirection: 1,
    strips: [...side({ sidewalk: 2.4, verge: 1.2, parking: 2.4 }), strip('lane', 3.35), strip('turn', 3.05),
      strip('lane', 3.35), ...mirror(side({ sidewalk: 2.4, verge: 1.2, parking: 2.4 }))],
    sources: ['fdotFdm210', 'miamiDadeGrid', 'r7'],
    note: '21.8 m ROW (Miami-Dade half-section collectors are at least 24.4 m). Centre turn lane.',
  },
  local: {
    label: 'Local street', speed: 11.2, lanesPerDirection: 1,
    strips: [...side({ sidewalk: 1.5, verge: 1.8 }), ...lanes(2, 3.05), strip('parking', 2.1),
      ...mirror(side({ sidewalk: 1.5, verge: 1.8 }))],
    sources: ['nactoSidewalk', 'psrcSidewalk', 'r7'],
    note: '14.8 m ROW (50 ft). One parking strip on the right-hand side of travel (the strips run left to right).',
  },
  alley: {
    label: 'Alley', speed: 6.7, lanesPerDirection: 0.5,
    strips: [strip('lane', 6.1)],
    sources: ['r7'],
    note: 'One shared 6.1 m lane behind midrise blocks; service and chases.',
  },
});

/**
 * District profiles: how a district polygon is cut into blocks and lots.
 *
 * - `street`: the cross-section class on every lattice street.
 * - `block`: block FACE ranges in metres (inside the right-of-way). `short` runs across the lots' depth, `long` along
 *   their frontage. `nominal` is the figure R7 §3.3 plans, kept for the record; the ranges bracket it on the side that
 *   keeps the street share inside `ROW_SHARE_RANGE` (denser districts may only grow, sparse ones only shrink).
 * - `rows`: lot rows across the block, each fronting the street on its side (2), or one row of deep parcels (1).
 * - `alley`: width of the alley running along the middle of the block between the two rows (0: none).
 * - `lot.frontage`: frontage range along the long side; `lot.count` (optional) limits lots per row; `lot.corner.extra`
 *   adds metres to the frontage range of a corner lot, which also fronts the side street.
 * - `lot.area`: sanity range in square metres for what stands on the lot (houses on 780 m2 lots, towers on 1,350 m2).
 * - `junctionsPerKm2`: R7's estimate for the nominal block, for comparison only.
 * Lot depth is not a field: it is `(short - alley) / rows`, so it follows the block.
 */
export const DISTRICT_PROFILES = freezeDeep({
  downtown: {
    label: 'Downtown', street: 'downtown',
    block: { nominal: [90, 120], short: [90, 108], long: [120, 138] },
    rows: 2, alley: 0,
    lot: { frontage: [27, 36], corner: { extra: 0 }, area: [1000, 2000] },
    junctionsPerKm2: 66,
    sources: ['uliPortland', 'cityBlock', 'uliOffice', 'spurGround', 'r7'],
    note: '2 rows of 4 lots, 30 x 45 m; towers take paired lots (2,300 to 2,600 m2 floor plates).',
  },
  midrise: {
    label: 'Midrise', street: 'downtown',
    block: { nominal: [80, 160], short: [80, 92], long: [160, 184] },
    rows: 2, alley: 6.1,
    lot: { frontage: [20, 30], corner: { extra: 0 }, area: [700, 1300] },
    junctionsPerKm2: 57,
    sources: ['cityBlock', 'spurGround', 'r7'],
    note: '20 to 30 m frontage, 37 m deep, a 6.1 m alley between the rows (37 + 6.1 + 37 = 80.1 m).',
  },
  corridor: {
    label: 'Arterial corridor', street: 'collector',
    block: { nominal: [120, 250], short: [120, 138], long: [250, 275] },
    rows: 2, alley: 0,
    lot: { frontage: [40, 60], corner: { extra: 0 }, area: [2400, 4200] },
    junctionsPerKm2: 26,
    sources: ['matthewsStrip', 'idahoParking', 'miamiDadeGrid', 'r7'],
    note: 'Pads of 40 x 55 m (fast food) and 50 x 45 m (gas) fit; a strip centre or a supermarket takes several lots.',
  },
  suburb: {
    label: 'Suburb', street: 'local',
    block: { nominal: [75, 230], short: [75, 85], long: [220, 250] },
    rows: 2, alley: 0,
    lot: { frontage: [20, 24], corner: { extra: 3 }, area: [700, 1150] },
    junctionsPerKm2: 45,
    sources: ['nahbLots', 'r7'],
    note: '21 x 37.5 m (790 m2) lots, median new US lot 780 to 794 m2; corner lots are 3 m wider.',
  },
  industrial: {
    label: 'Industrial', street: 'collector',
    block: { nominal: [200, 300], short: [180, 200], long: [270, 300] },
    rows: 1, alley: 0,
    lot: { frontage: [60, 330], count: [1, 4], corner: { extra: 0 }, area: [10000, 66000] },
    junctionsPerKm2: 14,
    sources: ['r7'],
    note: '1 to 4 parcels per block; the front side is chosen per block. Warehouses 60 to 120 m deep are the buildings kit.',
  },
});
