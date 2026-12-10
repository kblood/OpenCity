// The facade layer table, the style -> layer map and the room-card kinds. Engine-free: the shader reads these as
// constants and per-instance numbers, the atlas builder (tools/facades/build_atlas.py) writes the matching manifest.

/** Material layers of the atlas, in texture-array order (export/facades/manifest.json `layers`). */
export const LAYERS = Object.freeze(['stucco', 'concrete', 'brick', 'block', 'metal-rib', 'siding', 'membrane', 'roof-tile', 'trim']);
export const LAYER = Object.freeze(Object.fromEntries(LAYERS.map((id, index) => [id, index])));

/** Rows of the trim sheet (layer 'trim'), as [first, last) eighths of its tile. */
export const TRIM_ROWS = Object.freeze({
  cornice: [0, 1], sill: [1, 2], 'frame-metal': [2, 3], 'frame-painted': [3, 4], rollup: [4, 6], awning: [6, 7], brushed: [7, 8],
});

/**
 * How a wall face is laid out. The shader switches on the number.
 * - none: texture only (B9/R7-3 wall pieces whose openings are real geometry, sidewalls, sheds without windows)
 * - punched: windows in a wall, one per bay and storey (apartments, hotels, small offices)
 * - ribbon: continuous glass bands between solid spandrels (offices, 1960-90s)
 * - curtain: full-height glass with mullions and dark spandrel glass at the slabs (towers)
 * - industrial: roll-up doors at grade on the door face, a high clerestory band, no other windows
 * - pane: the whole face is glass with a room behind it (house windows, kit panes)
 * - coping: a parapet cap or cornice drawn from the trim sheet
 * - awning: a fabric awning drawn from the trim sheet with stripes
 * - roof: flat roof (top face uses the roof layer)
 */
export const SCHEMES = Object.freeze({ none: 0, punched: 1, ribbon: 2, curtain: 3, industrial: 4, pane: 5, coping: 6, awning: 7, roof: 8 });

/** Room-card kinds; the shader picks one of the kind's cards per window. Order = the kind number. */
export const ROOM_KINDS = Object.freeze(['apartment', 'office', 'hotel', 'shop', 'storage', 'lobby', 'garage', 'dark']);
export const ROOM_KIND = Object.freeze(Object.fromEntries(ROOM_KINDS.map((id, index) => [id, index])));

/** Room cards in texture-array order (tools/blender/facade_rooms.py ROOMS) with the kind each belongs to. */
export const ROOMS = Object.freeze([
  ['apartment-living', 'apartment'], ['apartment-bedroom', 'apartment'], ['apartment-dining', 'apartment'],
  ['office-open', 'office'], ['office-meeting', 'office'], ['hotel', 'hotel'],
  ['shop-grocery', 'shop'], ['shop-clothing', 'shop'], ['shop-cafe', 'shop'],
  ['storage', 'storage'], ['lobby', 'lobby'], ['garage', 'garage'], ['dark', 'dark'],
].map(([id, kind]) => Object.freeze({ id, kind })));

/** First card and card count per kind, in ROOM_KINDS order: [first, count]. */
export const KIND_CARDS = Object.freeze(ROOM_KINDS.map(kind => {
  const first = ROOMS.findIndex(room => room.kind === kind);
  return Object.freeze([first, ROOMS.filter(room => room.kind === kind).length]);
}));

/** Facade styles of the R7-3 kit (buildings/real-scale.js FACADE_STYLES) -> wall layer and default scheme. */
export const STYLES = Object.freeze({
  stucco: { layer: 'stucco', scheme: 'punched' },
  'stucco-band': { layer: 'stucco', scheme: 'ribbon' },
  brick: { layer: 'brick', scheme: 'punched' },
  precast: { layer: 'concrete', scheme: 'punched' },
  'tilt-up': { layer: 'concrete', scheme: 'none' },
  'block-cmu': { layer: 'block', scheme: 'none' },
  'curtain-wall': { layer: 'concrete', scheme: 'curtain' },
  'metal-panel': { layer: 'metal-rib', scheme: 'industrial' },
  'storefront-metal': { layer: 'stucco', scheme: 'none' },
  'concrete-open': { layer: 'concrete', scheme: 'none' },
  siding: { layer: 'siding', scheme: 'none' },
});

/** Room card ids of the R7-3 kit (real-scale.js ROOM_CARDS) -> room kind. 'none' means opaque (no interior). */
export const CARD_KIND = Object.freeze({
  apartment: 'apartment', office: 'office', hotel: 'hotel', shop: 'shop', storage: 'storage', lobby: 'lobby', garage: 'garage',
  dark: 'dark', none: null,
});
