// C12 character variety: who the people in the city look like. Pure data and seeded rolls, no three.js, so tools/sync.mjs
// (through avatar-config.js) and node tests can import it.
//
// Two layers:
// - A **cast** is a small fixed set of CharacterCreator rigs (sex, body, hair style, garments). Rigs are created once and
//   prewarmed; their structure never changes at run time, so the shader program count stays constant (A7g).
// - A **look** recolours a rig or a silhouette: skin tone, hair colour, garment colours from a coherent palette. Recolouring
//   only writes material colours and per-instance attributes, so a new look costs no compile and no upload.
// Every far pedestrian is a batched silhouette that takes the full look (sex shape, height, build, hair or hat, skirt).

// A natural range of skin tones, light to deep (CharacterCreator multiplies its skin texture by this colour).
export const SKIN_TONES = Object.freeze(['#ecc3a8', '#e0b294', '#d2a083', '#c99a80', '#bb8a6c', '#ab7a5c', '#98684a',
  '#86583c', '#724a31', '#5e3b26', '#4b2f1f', '#3b2519']);
const HAIR = Object.freeze({
  black: '#151110', darkBrown: '#2b1e16', brown: '#4a3223', lightBrown: '#6f4d33', auburn: '#6b2f1e', ginger: '#9c4b25',
  darkBlonde: '#8c6e45', blonde: '#b99b62', platinum: '#d4c6a2', grey: '#87837e', white: '#cdc9c2',
});
export const HAIR_COLORS = HAIR;

// Hair styles the rigs use (MakeHuman CC0 meshes via CharacterCreator) and what a silhouette draws for each.
// Silhouette hair: 0 bald, 1 short, 2 long, 3 hat.
export const HAIR_STYLES = Object.freeze({
  none: { silhouette: 0 }, short02: { silhouette: 1 }, short04: { silhouette: 1 }, afro01: { silhouette: 1 },
  bob02: { silhouette: 2 }, long01: { silhouette: 2 }, ponytail01: { silhouette: 2 }, braid01: { silhouette: 2 },
});

// Coherent colour palettes: a look picks one palette and draws every garment colour from its roles, so an outfit reads
// as chosen rather than random. Colours are sRGB hex.
export const PALETTES = Object.freeze({
  denim: { top: ['#f1efe9', '#9ea3a8', '#2a3550', '#1d1d20', '#6e2430', '#c9a13b', '#3f6b4f'],
    bottom: ['#3d5f8c', '#2c3f5c', '#1e2026', '#59779e'], outer: ['#5a4632', '#2a2c30', '#7a5c3c', '#40556b'],
    shoes: ['#ececec', '#5a3a22', '#1c1b1b'] },
  office: { top: ['#f4f3ef', '#a9c4de', '#e7c9cf', '#c7c1dc', '#f0e6d2'],
    bottom: ['#33353b', '#232c40', '#1a1a1c', '#8b7d62'], outer: ['#232c40', '#3a3c42', '#a5835a', '#1c1c1e'],
    shoes: ['#161515', '#4a2e1d'] },
  earth: { top: ['#68704a', '#b39467', '#9a4f2c', '#ece2cc', '#5b4331', '#7d7a5a'],
    bottom: ['#5c5240', '#8a7a58', '#3b3a30', '#6d5a44'], outer: ['#6a5a3c', '#4d4f36', '#8b6a44'],
    shoes: ['#4a301f', '#6c5038', '#2a2420'] },
  street: { top: ['#141416', '#b8262b', '#f2f2f2', '#59606b', '#1f6f74', '#d8b24a'],
    bottom: ['#141416', '#3b3f46', '#2c3f5c', '#5f6268'], outer: ['#141416', '#2f3a2d', '#6b1d22', '#3d4552'],
    shoes: ['#f4f4f4', '#141416', '#b8262b'] },
  summer: { top: ['#a7d8c7', '#f1a38e', '#9cc3e6', '#f4ecd6', '#e8d27a', '#d9a5c8'],
    bottom: ['#d9ccb0', '#f4f1ea', '#7f9fbf', '#b9a57f'], outer: ['#c2b49a', '#8fa9bf'],
    shoes: ['#efefef', '#c9a77f', '#8a6a4a'] },
  evening: { top: ['#1c1a24', '#5b1a2e', '#22304d', '#3b2a4a', '#8b6c2c'],
    bottom: ['#141416', '#1c1a24', '#2b2b32'], outer: ['#141416', '#2e2e34', '#4a3a30'],
    shoes: ['#101010', '#3a1f1a'] },
});
const PALETTE_WEIGHTS = [['denim', 5], ['office', 3], ['earth', 3], ['street', 3], ['summer', 2], ['evening', 1]];

/** Hair styles a fedora fits over (the rig gets a hat slot when its cast has one). */
export const HAT_HAIR = new Set(['none', 'short02', 'short04']);
const HAT_COLORS = ['#2a2a2e', '#4a3a2c', '#6b5a44', '#232c40', '#8a7a62', '#3b3f46', '#b9ab8c'];

// Uniforms for roles (the rig keeps its garments; the role decides the colours and the cap).
export const UNIFORMS = Object.freeze({
  // The shirt's secondary (collar and cuffs) is a slightly darker navy: a uniform reads as one colour.
  police: { top: '#1f2b45', topSecondary: '#18223a', bottom: '#181d28', outer: '#161c2a', shoes: '#0f0f10', hat: '#1b2438',
    hatBand: '#d9d6cf' },
});

/** Seeded generator in [0, 1): mulberry32. */
export function lookRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = a + 0x6d2b79f5 >>> 0;
    let t = a;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
/** A stable 32-bit hash of a string or number (car and actor ids). */
export function lookSeed(value, salt = 0) {
  const text = String(value);
  let h = (2166136261 ^ salt) >>> 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h;
}
const pick = (random, list) => list[Math.floor(random() * list.length) % list.length];
function weighted(random, entries) {
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = random() * total;
  for (const [value, weight] of entries) if ((roll -= weight) < 0) return value;
  return entries.at(-1)[0];
}

/** Hair colour for a skin tone index and age (0 young adult .. 1 elderly). */
export function hairColor(random, skinIndex, age) {
  if (age > 0.72 || age > 0.5 && random() < 0.45) return random() < 0.55 ? HAIR.grey : HAIR.white;
  const deep = skinIndex / (SKIN_TONES.length - 1);
  const fair = 1 - deep;
  return HAIR[weighted(random, [['black', 2 + 6 * deep], ['darkBrown', 3 + 2 * deep], ['brown', 3], ['lightBrown', 1 + 2 * fair],
    ['auburn', 0.4 + fair], ['ginger', 0.1 + 0.8 * fair * fair], ['darkBlonde', 0.2 + 2 * fair * fair],
    ['blonde', 0.1 + 2 * fair * fair], ['platinum', 0.05 + 0.4 * fair * fair]])];
}

// The garments of a rig, by role: the CharacterCreator item ids and which colour role each takes.
const GARMENT_ROLE = { shirt: 'top', tshirt: 'top', hoodie: 'top', dress: 'top', jeans: 'bottom', shorts: 'bottom',
  skirt: 'bottom', boots: 'shoes', shoes: 'shoes', jacket: 'outer', trenchcoat: 'outer' };

/**
 * The pedestrian rigs: eight ambient people and four reserved (officers, suspects, fares, mission contacts).
 * `body` is CharacterCreator sliders (-1..1); age 0..1 maps to the slider through `bodySliders`.
 */
export const PEDESTRIAN_CAST = Object.freeze([
  { sex: 'female', hair: 'long01', outfit: ['dress', 'shoes'], age: 0.15, body: { height: -0.15, weight: -0.2, proportions: 0.4 } },
  { sex: 'male', hair: 'short02', outfit: ['tshirt', 'jeans', 'shoes'], age: 0.1, body: { height: 0.35, muscle: 0.35, weight: -0.1 } },
  { sex: 'female', hair: 'ponytail01', outfit: ['shirt', 'skirt', 'boots'], age: 0.3, body: { height: 0.2, weight: 0.05 } },
  { sex: 'male', hair: 'none', outfit: ['hoodie', 'jeans', 'shoes'], age: 0.55, body: { height: -0.25, weight: 0.55, muscle: -0.1 } },
  { sex: 'female', hair: 'bob02', outfit: ['tshirt', 'jeans', 'jacket', 'shoes'], age: 0.4, body: { height: -0.4, weight: 0.3 } },
  { sex: 'male', hair: 'afro01', outfit: ['shirt', 'jeans', 'shoes'], age: 0.2, body: { height: 0.6, weight: -0.3, muscle: 0.1 } },
  { sex: 'female', hair: 'braid01', outfit: ['hoodie', 'shorts', 'shoes'], age: 0.05, body: { height: -0.05, muscle: 0.2, weight: -0.25 } },
  { sex: 'male', hair: 'short04', outfit: ['shirt', 'jeans', 'trenchcoat', 'boots'], age: 0.8, body: { height: 0.05, weight: 0.2 } },
  // Reserved: plain enough for a police uniform, a fare or a suspect.
  { sex: 'male', hair: 'short04', outfit: ['shirt', 'jeans', 'boots'], age: 0.3, body: { height: 0.3, muscle: 0.4 } },
  { sex: 'female', hair: 'ponytail01', outfit: ['shirt', 'jeans', 'boots'], age: 0.2, body: { height: 0.1, muscle: 0.2 } },
  { sex: 'male', hair: 'short02', outfit: ['shirt', 'jeans', 'boots'], age: 0.45, body: { height: -0.1, weight: 0.35 } },
  { sex: 'female', hair: 'bob02', outfit: ['shirt', 'jeans', 'boots'], age: 0.35, body: { height: -0.2 } },
].map(Object.freeze));

/** Traffic driver rigs (life-view) and carjack puppets: what shows through a windscreen is sex, hair, skin and top. */
export const DRIVER_CAST = Object.freeze([
  { sex: 'male', hair: 'short02', outfit: ['tshirt', 'jeans', 'shoes'], age: 0.25, body: { height: 0.2 } },
  { sex: 'female', hair: 'long01', outfit: ['shirt', 'jeans', 'shoes'], age: 0.2, body: { height: -0.15 } },
  { sex: 'male', hair: 'none', outfit: ['shirt', 'jeans', 'jacket', 'boots'], age: 0.6, body: { weight: 0.4 } },
  { sex: 'female', hair: 'bob02', outfit: ['hoodie', 'jeans', 'shoes'], age: 0.35, body: { height: -0.3, weight: 0.15 } },
].map(Object.freeze));
export const OFFICER_CAST = Object.freeze([PEDESTRIAN_CAST[8]]);

/** Player avatar presets (`?avatar=`). `default` is the original courier; the others use the same wardrobe. */
export const PLAYER_PRESETS = Object.freeze({
  default: { sex: 'male', body: { height: 0.12, muscle: 0.22, age: 0.15 }, outfit: ['jacket', 'jeans', 'boots'], hair: 'short04',
    skin: '#9e7059', hairColor: '#302622', colors: { jacket: { primary: '#b3733e', secondary: '#373e3b' }, jeans: { primary: '#303b47' },
      boots: { primary: '#33312d' } } },
  runner: { sex: 'female', body: { height: 0.15, muscle: 0.3, weight: -0.2, age: 0.1 }, outfit: ['hoodie', 'jeans', 'shoes'],
    hair: 'ponytail01', skin: '#86583c', hairColor: HAIR.black, colors: { hoodie: { primary: '#2d3a4e', secondary: '#c9a13b' },
      jeans: { primary: '#1e2026' }, shoes: { primary: '#ececec', secondary: '#1c1b1b' } } },
  suit: { sex: 'male', body: { height: 0.3, weight: 0.1, age: 0.45 }, outfit: ['shirt', 'jeans', 'trenchcoat', 'shoes'], hair: 'none',
    skin: '#4b2f1f', hairColor: HAIR.black, colors: { shirt: { primary: '#f4f3ef' }, jeans: { primary: '#1a1a1c' },
      trenchcoat: { primary: '#2e2e34', secondary: '#1c1c1e' }, shoes: { primary: '#161515', secondary: '#161515' } } },
  street: { sex: 'female', body: { height: -0.2, age: 0.2 }, outfit: ['tshirt', 'skirt', 'boots', 'jacket'], hair: 'bob02',
    skin: '#e0b294', hairColor: HAIR.auburn, colors: { tshirt: { primary: '#f2f2f2', secondary: '#141416' }, skirt: { primary: '#141416' },
      jacket: { primary: '#141416', secondary: '#3a3c42' }, boots: { primary: '#141416', secondary: '#141416' } } },
});

/** Every hair style and garment the game loads (tools/sync copies these into public/avatar-assets). */
export function wardrobeFiles() {
  const casts = [...PEDESTRIAN_CAST, ...DRIVER_CAST, ...Object.values(PLAYER_PRESETS)];
  return {
    hair: [...new Set(casts.map(cast => cast.hair).filter(id => id && id !== 'none'))].sort(),
    clothing: [...new Set(casts.flatMap(cast => cast.outfit))].sort(),
    sexes: [...new Set(casts.map(cast => cast.sex))].sort(),
  };
}

/** CharacterCreator body sliders for a cast entry: age 0..1 adult to elderly maps to the age slider. */
export function bodySliders(cast) {
  const age = 0.05 + 0.75 * (cast.age ?? 0.2);
  return { ...cast.body, age, ...(cast.sex === 'female' ? { breastSize: 0.25 + 0.3 * ((cast.body?.weight ?? 0) + 0.5) } : {}) };
}

/** Options for ccCharacters().create for a cast entry and an initial look. */
export function castOptions(cast, look = rollLook(lookRandom(1), cast)) {
  return { sex: cast.sex, hair: cast.hair === 'none' ? null : cast.hair, outfit: [...cast.outfit], body: bodySliders(cast),
    skin: look.skin, hairColor: look.hairColor, colors: look.colors };
}

function garmentColors(outfit, roles) {
  const colors = {};
  for (const id of outfit) {
    const role = GARMENT_ROLE[id];
    if (!role) continue;
    colors[id] = { primary: roles[role] };
    if (role === 'top') colors[id].secondary = roles.topSecondary ?? roles.bottom;
    else if (role === 'outer') colors[id].secondary = roles.outerSecondary ?? roles.top;
    else if (role === 'shoes') colors[id].secondary = roles.shoesSecondary ?? roles.shoes;
  }
  return colors;
}

/**
 * A look for a rig (`cast` given: its garments stay, colours change) or a free silhouette (no cast: sex, build, hair,
 * skirt and hat are rolled too). `role` 'police' dresses the uniform.
 * Returns { sex, skin, skinIndex, hairColor, colors, silhouette } where silhouette is the batched far figure:
 * { top, bottom, legs, skin, hair, hairStyle (0 bald 1 short 2 long 3 hat), skirt (0 none 1 skirt 2 dress), shorts, sleeves
 * (short), height, width, hips }.
 */
export function rollLook(random, cast = null, role = null, from = null) {
  const sex = cast?.sex ?? (random() < 0.5 ? 'female' : 'male');
  const age = cast?.age ?? Math.min(1, random() * random() * 1.4);
  const skinIndex = from ? from.skinIndex : Math.floor(random() * SKIN_TONES.length);
  const skin = SKIN_TONES[skinIndex];
  const outfit = cast?.outfit ?? rollOutfit(random, sex);
  const palette = PALETTES[weighted(random, age > 0.55 ? [['office', 3], ['earth', 4], ['denim', 2], ['evening', 1]] : PALETTE_WEIGHTS)];
  let roles = { top: pick(random, palette.top), bottom: pick(random, palette.bottom), outer: pick(random, palette.outer),
    shoes: pick(random, palette.shoes) };
  if (roles.top === roles.bottom) roles.bottom = pick(random, palette.bottom);
  if (from?.roles) roles = { ...from.roles };
  let hat = null;
  if (role === 'police') {
    roles = { ...UNIFORMS.police };
    hat = { color: UNIFORMS.police.hat, band: UNIFORMS.police.hatBand, kind: 'police' };
  }
  let hairStyle;
  if (cast) hairStyle = HAIR_STYLES[cast.hair]?.silhouette ?? 1;
  else hairStyle = sex === 'female' ? (random() < 0.72 ? 2 : random() < 0.9 ? 1 : 0) : (random() < 0.2 + 0.4 * age ? 0 : random() < 0.94 ? 1 : 2);
  // Hats: MakeHuman's fedoras on short hair or a bald head; a silhouette draws any hat as crown and brim.
  const hatChance = cast ? (HAT_HAIR.has(cast.hair) ? 0.2 + 0.2 * age : 0) : 0.12;
  if (!hat && random() < hatChance) hat = { color: pick(random, HAT_COLORS), kind: random() < 0.7 ? 'fedora' : 'fedoraCocked' };
  const hair = from?.hairColor ?? hairColor(random, skinIndex, age);
  if (from && !role) hat = from.hat && cast && HAT_HAIR.has(cast.hair) ? from.hat : null;
  const colors = garmentColors(outfit, roles);
  const outerId = outfit.find(id => GARMENT_ROLE[id] === 'outer');
  const skirt = outfit.includes('dress') ? 2 : outfit.includes('skirt') ? 1 : 0;
  const shorts = outfit.includes('shorts');
  const body = cast?.body ?? { height: (random() - 0.5) * 1.1 + (sex === 'male' ? 0.15 : -0.1), weight: (random() - 0.4) * 1.1,
    muscle: (random() - 0.5) * 0.8 };
  const silhouette = {
    top: outerId ? roles.outer : roles.top,
    // Bare legs under a skirt, dress or shorts.
    bottom: skirt === 2 ? roles.top : roles.bottom,
    legs: skirt || shorts ? skin : roles.bottom,
    skin, hair: hat ? hat.color : hairStyle ? hair : skin, hairStyle: hat ? 3 : hairStyle, skirt, shorts,
    sleeves: !outerId && (outfit.includes('tshirt') || outfit.includes('dress')),
    height: (sex === 'male' ? 1.0 : 0.94) * (1 + 0.06 * (body.height ?? 0)) * (age > 0.75 ? 0.98 : 1),
    width: (sex === 'male' ? 1.04 : 0.92) * (1 + 0.12 * (body.weight ?? 0) + 0.05 * (body.muscle ?? 0)),
    hips: sex === 'male' ? 0.96 : 1.14,
  };
  return { sex, age, skin, skinIndex, hairColor: hair, colors, hat, silhouette, roles, role: role ?? null };
}

function rollOutfit(random, sex) {
  const female = sex === 'female';
  const top = female ? weighted(random, [['tshirt', 3], ['shirt', 3], ['hoodie', 1.5], ['dress', 2.5]])
    : weighted(random, [['tshirt', 4], ['shirt', 4], ['hoodie', 2]]);
  const outfit = [top];
  if (top !== 'dress') outfit.push(female ? weighted(random, [['jeans', 4], ['skirt', 3], ['shorts', 1]]) : weighted(random, [['jeans', 6], ['shorts', 1]]));
  outfit.push(random() < 0.6 ? 'shoes' : 'boots');
  if (top !== 'hoodie' && random() < 0.35) outfit.push(top === 'dress' || random() < 0.5 ? 'trenchcoat' : 'jacket');
  if (top === 'dress' && outfit.includes('trenchcoat')) outfit.pop();
  return outfit;
}

/** The driver cast a seat prefers (stable per car seat key, e.g. `traffic-12:driver`). */
export const driverCast = key => lookSeed(key, 0x5eed) % DRIVER_CAST.length;
/**
 * The look of a traffic car occupant: colours stable per seat key, on a driver rig (`cast`, default the seat's preferred
 * one). The seated rig, the distant proxy and the carjack puppet all call this with the same arguments.
 */
export function driverLook(key, role = null, cast = driverCast(key)) {
  return { cast, ...rollLook(lookRandom(lookSeed(key, 0xd21e + cast)), DRIVER_CAST[cast], role) };
}

/**
 * `look` worn by a rig of another cast: same skin, hair colour, garment colours by role and hat where it fits. Used when a
 * carjack puppet hands over to a pedestrian, so the person who lands is the person who was pulled out.
 */
export function adoptLook(cast, look, seed = 1) {
  return rollLook(lookRandom(seed), cast, look.role, look);
}

/** How well a cast can play a look (sex, then hair length): higher is better. */
export function castMatch(cast, look) {
  if (!cast || !look) return 0;
  const hair = HAIR_STYLES[cast.hair]?.silhouette ?? 1;
  const wanted = look.silhouette.hairStyle === 3 ? hair : look.silhouette.hairStyle;
  return (cast.sex === look.sex ? 2 : 0) + (hair === wanted ? 1 : 0);
}
