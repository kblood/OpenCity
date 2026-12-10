// GameSystems character-cc extension: the saved form of a character's look (body, colours, hair, facial hair, makeup,
// garments, accessories). Source of truth: GameSystems/extensions/character-cc. Pure (no three.js): a save system can
// validate, migrate and store it without a renderer.
//
//   { schema: 'gamesystems.look.v1', sex: 'male'|'female', body: { sliderId: -1..1 }, skin, eyeColor,
//     hair: { style|null, color }, facialHair: { style|null, color|null },
//     makeup: { lips|lids|cheeks: { color, amount 0..1 } | null },
//     outfit: { top|outer|bottom|shoes: { id, primary?, secondary? } | null },
//     accessories: { hat|helmet|glasses|neck|wrist|ears: { id, color? } | null } }
//
// normalizeLook() is TOLERANT: an unknown item, style or colour is dropped (or reset to the default) and reported in
// `problems`, it never throws on content, so an old save with a removed garment still loads. migrateLook() upgrades
// older shapes; each future version adds one pure step to MIGRATIONS.

export const LOOK_SCHEMA = 'gamesystems.look.v1';
export const LOOK_SLOTS = Object.freeze({
  outfit: ['top', 'outer', 'bottom', 'shoes'],
  accessories: ['hat', 'helmet', 'glasses', 'neck', 'wrist', 'ears'],
  makeup: ['lips', 'lids', 'cheeks'],
});
const HEX = /^#[0-9a-f]{6}$/i;
const SEXES = ['male', 'female'];
const DEFAULTS = Object.freeze({ skin: '#c99a80', eyeColor: '#4a2f19', hairColor: '#3b2a1e' });

/** A plain default look (no garments: the game's preset or catalog default fills them). */
export function defaultLook(sex = 'male') {
  return {
    schema: LOOK_SCHEMA, sex: SEXES.includes(sex) ? sex : 'male', body: {}, skin: DEFAULTS.skin, eyeColor: DEFAULTS.eyeColor,
    hair: { style: 'short02', color: DEFAULTS.hairColor }, facialHair: { style: null, color: null },
    makeup: Object.fromEntries(LOOK_SLOTS.makeup.map(region => [region, null])),
    outfit: Object.fromEntries(LOOK_SLOTS.outfit.map(slot => [slot, null])),
    accessories: Object.fromEntries(LOOK_SLOTS.accessories.map(slot => [slot, null])),
  };
}

// Older shapes -> v1. The "v0" shape is the character create options ({ sex, hair, hairColor, outfit: [ids], colors }).
const MIGRATIONS = {
  v0(data) {
    const look = defaultLook(data.sex);
    look.body = { ...(data.body ?? {}) };
    if (data.skin) look.skin = data.skin;
    if (data.eyeColor) look.eyeColor = data.eyeColor;
    look.hair = { style: data.hair === undefined ? 'short02' : data.hair, color: data.hairColor ?? DEFAULTS.hairColor };
    for (const id of Array.isArray(data.outfit) ? data.outfit : []) {
      const colors = data.colors?.[id] ?? {};
      look.outfit[`_${id}`] = { id, ...colors };        // slots unknown here; normalizeLook places them by catalog
    }
    return look;
  },
};

/** Upgrades any known older shape to the current schema (unknown shapes become a default look). */
export function migrateLook(data) {
  if (!data || typeof data !== 'object') return { look: defaultLook(), migrated: 'none' };
  if (data.schema === LOOK_SCHEMA) return { look: data, migrated: null };
  if (data.schema === undefined && ('outfit' in data || 'hair' in data || 'sex' in data)) return { look: MIGRATIONS.v0(data), migrated: 'v0' };
  return { look: defaultLook(), migrated: 'unknown' };
}

const color = (value, fallback, problems, where) => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string' && HEX.test(value)) return value.toLowerCase();
  problems.push(`${where}: bad colour ${JSON.stringify(value)}`);
  return fallback;
};
const ids = list => new Set(Array.isArray(list) ? list : list instanceof Set ? [...list] : Object.keys(list ?? {}));

/**
 * Validates and cleans a look against what the game ships. catalogs (all optional; an absent catalog accepts any id):
 *   hairStyles: [ids], facialHair: [ids], clothing: the clothing.json catalog, accessories: accessories.json,
 *   sliders: [slider ids]. Returns { look, problems }.
 */
export function normalizeLook(input, catalogs = {}) {
  const problems = [];
  const { look: raw, migrated } = migrateLook(input);
  if (migrated === 'unknown' || migrated === 'none') problems.push('look: unknown format, using the default');
  const look = defaultLook(SEXES.includes(raw.sex) ? raw.sex : 'male');
  if (raw.sex !== undefined && !SEXES.includes(raw.sex)) problems.push(`sex: ${JSON.stringify(raw.sex)}`);
  const sliders = catalogs.sliders ? ids(catalogs.sliders) : null;
  for (const [id, value] of Object.entries(raw.body ?? {})) {
    if (sliders && !sliders.has(id)) { problems.push(`body.${id}: unknown slider`); continue; }
    const number = Number(value);
    if (!Number.isFinite(number)) { problems.push(`body.${id}: not a number`); continue; }
    look.body[id] = Math.max(-1, Math.min(1, number));
  }
  look.skin = color(raw.skin, DEFAULTS.skin, problems, 'skin');
  look.eyeColor = color(raw.eyeColor, DEFAULTS.eyeColor, problems, 'eyeColor');

  const hairStyles = catalogs.hairStyles ? ids(catalogs.hairStyles) : null;
  const style = raw.hair?.style ?? null;
  look.hair = { style: style === 'none' ? null : style, color: color(raw.hair?.color, DEFAULTS.hairColor, problems, 'hair.color') };
  if (look.hair.style !== null && (typeof look.hair.style !== 'string' || (hairStyles && !hairStyles.has(look.hair.style)))) {
    problems.push(`hair.style: unknown ${JSON.stringify(look.hair.style)}`);
    look.hair.style = null;
  }
  const beards = catalogs.facialHair ? ids(catalogs.facialHair) : null;
  const beard = raw.facialHair?.style ?? null;
  look.facialHair = { style: beard, color: raw.facialHair?.color ? color(raw.facialHair.color, null, problems, 'facialHair.color') : null };
  if (beard !== null && (typeof beard !== 'string' || (beards && !beards.has(beard)))) {
    problems.push(`facialHair.style: unknown ${JSON.stringify(beard)}`);
    look.facialHair.style = null;
  }
  for (const region of LOOK_SLOTS.makeup) {
    const entry = raw.makeup?.[region];
    if (!entry) continue;
    const amount = Math.max(0, Math.min(1, Number(entry.amount) || 0));
    const hex = color(entry.color, null, problems, `makeup.${region}.color`);
    look.makeup[region] = amount > 0 && hex ? { color: hex, amount } : null;
  }

  // Garments: by catalog slot (an item that occupies two slots, a dress, fills both).
  const items = new Map((catalogs.clothing?.items ?? []).map(item => [item.id, item]));
  const slotOf = { top: 'top', outer: 'outerwear', bottom: 'bottom', shoes: 'shoes' };
  const occupies = item => item?.occupies ?? (item?.slot ? [item.slot] : []);
  for (const [key, entry] of Object.entries(raw.outfit ?? {})) {
    if (!entry) continue;
    const id = typeof entry === 'string' ? entry : entry.id;
    const item = items.get(id);
    if (catalogs.clothing && !item) { problems.push(`outfit.${key}: unknown item ${JSON.stringify(id)}`); continue; }
    const slots = catalogs.clothing ? LOOK_SLOTS.outfit.filter(slot => occupies(item).includes(slotOf[slot])) : [key].filter(slot => LOOK_SLOTS.outfit.includes(slot));
    if (!slots.length) { problems.push(`outfit.${key}: ${id} is not a garment slot item`); continue; }
    const clean = { id };
    for (const which of ['primary', 'secondary']) if (entry[which]) clean[which] = color(entry[which], undefined, problems, `outfit.${key}.${which}`);
    for (const which of ['primary', 'secondary']) if (clean[which] === undefined) delete clean[which];
    for (const slot of slots) look.outfit[slot] = clean;
  }
  const accessoryItems = catalogs.accessories?.items ?? null;
  for (const slot of LOOK_SLOTS.accessories) {
    const entry = raw.accessories?.[slot];
    if (!entry) continue;
    const id = typeof entry === 'string' ? entry : entry.id;
    if (typeof id !== 'string' || (accessoryItems && accessoryItems[id]?.slot !== slot)) {
      problems.push(`accessories.${slot}: unknown ${JSON.stringify(id)}`);
      continue;
    }
    look.accessories[slot] = { id, color: entry.color ? color(entry.color, null, problems, `accessories.${slot}.color`) : null };
  }
  return { look, problems };
}

/** Character create options (character-cc ccCharacters().create) for a normalised look; the wardrobe applies the rest. */
export function lookToCreateOptions(look) {
  const outfit = [], colors = {};
  for (const slot of LOOK_SLOTS.outfit) {
    const entry = look.outfit?.[slot];
    if (!entry?.id || outfit.includes(entry.id)) continue;
    outfit.push(entry.id);
    if (entry.primary || entry.secondary) colors[entry.id] = { primary: entry.primary, secondary: entry.secondary };
  }
  return { sex: look.sex, body: { ...look.body }, skin: look.skin, eyeColor: look.eyeColor,
    hair: look.hair?.style ?? null, hairColor: look.hair?.color, outfit: outfit.length ? outfit : ['none'], colors };
}

/** Item ids a look wears (for preloading and ownership checks), by kind. */
export function lookItems(look) {
  const garments = [...new Set(LOOK_SLOTS.outfit.map(slot => look.outfit?.[slot]?.id).filter(Boolean))];
  const accessories = LOOK_SLOTS.accessories.map(slot => look.accessories?.[slot]?.id).filter(Boolean);
  return { garments, accessories, hair: look.hair?.style ?? null, facialHair: look.facialHair?.style ?? null };
}
