// C16 wardrobe: what the player can buy, wear and have done at the barber, and what it costs. Pure data and functions
// (no three.js, no vendor imports), so avatar-config.js (and through it tools/sync.mjs, which runs before src/vendor
// exists in a clean clone), the shops and node tests can all import it.
//
// Ids are the CharacterCreator clothing.json garments, hair.json styles, GameSystems character-cc FACIAL_HAIR styles and
// public/assets/characters/accessories.json items; tests/wardrobe-catalog.test.js checks that every id here exists.
// Looks are gamesystems.look.v1 objects (character-cc look.js). Owned garments and accessories are free to wear again,
// in any colour; barber work (cut, dye, beard, makeup) is paid each time it changes.
import { HAIR_COLORS } from './appearance.js';

export const OUTFITTERS = Object.freeze({
  clothes: { id: 'thread-tack', name: 'Thread & Tack Outfitters', kind: 'outfitter' },
  barber: { id: 'brass-comb', name: 'Brass Comb Barbers', kind: 'barber' },
});

/** Garments by clothing.json id: the wardrobe slot it is sold for and the price in dollars. */
export const GARMENTS = Object.freeze({
  tshirt: { slot: 'top', price: 18 }, shirt: { slot: 'top', price: 28 }, hoodie: { slot: 'top', price: 35 },
  dress: { slot: 'top', price: 55 },
  jacket: { slot: 'outer', price: 70 }, trenchcoat: { slot: 'outer', price: 110 },
  jeans: { slot: 'bottom', price: 32 }, shorts: { slot: 'bottom', price: 16 }, skirt: { slot: 'bottom', price: 26 },
  shoes: { slot: 'shoes', price: 36 }, boots: { slot: 'shoes', price: 48 },
});

/** Accessories by accessories.json id (the police cap is not for sale). */
export const ACCESSORIES = Object.freeze({
  cap_baseball: { slot: 'hat', price: 15 }, beanie: { slot: 'hat', price: 14 }, beanie_pom: { slot: 'hat', price: 18 },
  hat_fedora: { slot: 'hat', price: 40 }, hat_fedora_cocked: { slot: 'hat', price: 40 },
  helmet_open: { slot: 'helmet', price: 75 }, helmet_fullface: { slot: 'helmet', price: 120 },
  glasses_round: { slot: 'glasses', price: 45 }, glasses_square: { slot: 'glasses', price: 45 },
  sunglasses: { slot: 'glasses', price: 30 }, sunglasses_aviator: { slot: 'glasses', price: 55 },
  chain: { slot: 'neck', price: 60 }, pendant: { slot: 'neck', price: 45 },
  watch: { slot: 'wrist', price: 85 }, bangle: { slot: 'wrist', price: 25 },
  earrings_stud: { slot: 'ears', price: 20 }, earrings_hoop: { slot: 'ears', price: 30 },
});

/** Hair styles the barber cuts (every hair.json style the game ships; avatar-config.js syncs them). */
export const HAIR_STYLES = Object.freeze(['short02', 'short04', 'afro01', 'bob02', 'bob01', 'long01', 'ponytail01', 'braid01']);
export const FACIAL_HAIR_STYLES = Object.freeze(['stubble', 'moustache', 'goatee', 'shortBeard', 'fullBeard']);
export const FACIAL_HAIR_LABELS = Object.freeze({ stubble: 'Stubble', moustache: 'Moustache', goatee: 'Goatee',
  shortBeard: 'Short beard', fullBeard: 'Full beard' });

export const BARBER = Object.freeze({ haircut: 25, headShave: 10, dye: 20, beard: 15, shave: 8, beardDye: 10, makeup: 12 });

/** Store departments: wardrobe slot, tab label and how the mirror frames it ('body' or 'head'). */
export const DEPARTMENTS = Object.freeze([
  { slot: 'top', label: 'Tops', focus: 'body' }, { slot: 'outer', label: 'Jackets', focus: 'body' },
  { slot: 'bottom', label: 'Bottoms', focus: 'body' }, { slot: 'shoes', label: 'Shoes', focus: 'body' },
  { slot: 'hat', label: 'Hats', focus: 'head' }, { slot: 'helmet', label: 'Helmets', focus: 'head' },
  { slot: 'glasses', label: 'Glasses', focus: 'head' }, { slot: 'neck', label: 'Necklaces', focus: 'head' },
  { slot: 'wrist', label: 'Wrist', focus: 'body' }, { slot: 'ears', label: 'Earrings', focus: 'head' },
].map(Object.freeze));
export const BARBER_DEPARTMENTS = Object.freeze([
  { id: 'hair', label: 'Haircut' }, { id: 'dye', label: 'Hair colour' }, { id: 'beard', label: 'Beard' },
  { id: 'makeup', label: 'Makeup' },
].map(Object.freeze));

export const GARMENT_COLORS = Object.freeze([
  ['Ink', '#1c1f26'], ['Charcoal', '#3a3c42'], ['Stone', '#8b8478'], ['Cream', '#e9e1cf'], ['White', '#f2f2ef'],
  ['Denim', '#3d5f8c'], ['Navy', '#23304a'], ['Olive', '#4f5634'], ['Rust', '#9a4a2c'], ['Wine', '#6b2638'],
  ['Mustard', '#c39a35'], ['Teal', '#2f6a6a'],
]);
export const ACCESSORY_COLORS = Object.freeze([
  ['Black', '#1a1a1c'], ['Silver', '#b8bcc2'], ['Gold', '#c9a34e'], ['Red', '#a4282c'], ['Blue', '#2d3a8c'],
  ['White', '#e8e6e0'], ['Olive', '#4f5634'], ['Tan', '#a07a52'],
]);
const LABEL = { darkBrown: 'Dark brown', lightBrown: 'Light brown', darkBlonde: 'Dark blonde' };
export const HAIR_DYES = Object.freeze([
  ...Object.entries(HAIR_COLORS).map(([key, hex]) => [LABEL[key] ?? key[0].toUpperCase() + key.slice(1), hex]),
  ['Plum', '#4f2240'], ['Teal', '#1f4f55'], ['Rose', '#a8586c'],
]);
export const MAKEUP_SHADES = Object.freeze({
  lips: { label: 'Lips', amount: 0.85, shades: [['Natural', '#9c5a52'], ['Red', '#a3303f'], ['Berry', '#6e2440'], ['Nude', '#b07a68']] },
  lids: { label: 'Eyes', amount: 0.75, shades: [['Smoke', '#2e2a2c'], ['Bronze', '#7a5233'], ['Plum', '#4e2a44'], ['Teal', '#2a5458']] },
  cheeks: { label: 'Cheeks', amount: 0.5, shades: [['Rose', '#c06a6a'], ['Peach', '#d08a6a'], ['Bronze', '#a0603e']] },
});

const OUTFIT = ['top', 'outer', 'bottom', 'shoes'];
const ACCESSORY_SLOTS = ['hat', 'helmet', 'glasses', 'neck', 'wrist', 'ears'];
const MAKEUP = ['lips', 'lids', 'cheeks'];

/** Garment ids a look wears, once each (a dress fills top and bottom). */
export function garmentIds(look) {
  return [...new Set(OUTFIT.map(slot => look?.outfit?.[slot]?.id).filter(Boolean))];
}
export function accessoryIds(look) {
  return ACCESSORY_SLOTS.map(slot => look?.accessories?.[slot]?.id).filter(Boolean);
}
/** What a look wears that the shop sells: the player owns these from the start. */
export function startingOwned(look) {
  return [...garmentIds(look).filter(id => GARMENTS[id]), ...accessoryIds(look).filter(id => ACCESSORIES[id])];
}
const sameMakeup = (a, b) => (a?.color ?? null) === (b?.color ?? null) && (a?.amount ?? 0) === (b?.amount ?? 0);

/**
 * The bill for going from look `before` to look `after`: new garments and accessories not in `owned` (a Set or array of
 * ids), and barber work. Recolouring an owned item and taking things off are free.
 * Returns { lines: [{ kind, id?, price }], total, owns: [ids bought] }.
 */
export function quote(before, after, owned = []) {
  const have = owned instanceof Set ? owned : new Set(owned);
  const lines = [], owns = [];
  for (const id of garmentIds(after)) {
    if (have.has(id) || !GARMENTS[id]) continue;
    lines.push({ kind: 'garment', id, price: GARMENTS[id].price });
    owns.push(id);
  }
  for (const id of accessoryIds(after)) {
    if (have.has(id) || !ACCESSORIES[id]) continue;
    lines.push({ kind: 'accessory', id, price: ACCESSORIES[id].price });
    owns.push(id);
  }
  const hairBefore = before?.hair?.style ?? null, hairAfter = after?.hair?.style ?? null;
  if (hairAfter !== hairBefore) lines.push({ kind: hairAfter ? 'haircut' : 'headShave', id: hairAfter, price: hairAfter ? BARBER.haircut : BARBER.headShave });
  if (hairAfter && (after?.hair?.color ?? null) !== (before?.hair?.color ?? null)) lines.push({ kind: 'dye', price: BARBER.dye });
  const beardBefore = before?.facialHair?.style ?? null, beardAfter = after?.facialHair?.style ?? null;
  if (beardAfter !== beardBefore) lines.push({ kind: beardAfter ? 'beard' : 'shave', id: beardAfter, price: beardAfter ? BARBER.beard : BARBER.shave });
  if (beardAfter && (after?.facialHair?.color ?? null) !== (before?.facialHair?.color ?? null)) lines.push({ kind: 'beardDye', price: BARBER.beardDye });
  for (const region of MAKEUP) {
    const next = after?.makeup?.[region] ?? null;
    if (next && next.amount > 0 && !sameMakeup(before?.makeup?.[region], next)) lines.push({ kind: 'makeup', id: region, price: BARBER.makeup });
  }
  return { lines, total: lines.reduce((sum, line) => sum + line.price, 0), owns };
}

// C15 water:soaked regions (GameSystems water SOAK_REGIONS: bands of standing height) and the top of each band.
const SOAK_TOPS = Object.freeze({ feet: 0.1, legs: 0.52, torso: 0.82, arms: 0.85, head: 1 });
/**
 * C15's soaking ({ feet, legs, torso, arms, head }, each 0..1) as one wardrobe wetness: the wettest region's level, wet up
 * to the top of the highest band that is at least half as wet. Rain (upper body only) reads as a light soak to the head.
 */
export function soakToWetness(regions = {}) {
  const wet = Object.keys(SOAK_TOPS).map(name => [name, Math.min(1, Math.max(0, Number(regions?.[name]) || 0))]);
  const level = Math.max(0, ...wet.map(([, value]) => value));
  if (!level) return { level: 0, waterline: 0 };
  return { level, waterline: Math.max(...wet.filter(([, value]) => value >= level / 2).map(([name]) => SOAK_TOPS[name])) };
}

/** Every hair style and garment the wardrobe can put on the player (avatar-config.js ships their files). */
export function storeFiles() {
  return { hair: [...HAIR_STYLES], clothing: Object.keys(GARMENTS) };
}
