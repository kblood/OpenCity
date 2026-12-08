// C16: the saved form of the player's appearance, for the save slots and the coming SaveService. Pure (no three.js):
//   { version: 1, look: gamesystems.look.v1 (character-cc look.js), owned: [garment and accessory ids the player bought] }
// decodeAppearance() is tolerant like normalizeLook(): an unknown item is dropped and reported, never thrown, so a save
// made with an item the game no longer ships still loads. Anything the look wears counts as owned.
import { normalizeLook } from '../../vendor/extensions/character-cc/look.js';
import { ACCESSORIES, GARMENTS, startingOwned } from './wardrobe-catalog.js';

export const APPEARANCE_VERSION = 1;

/** The look of a player preset (avatar-config.js PLAYER_PRESETS: CharacterCreator create options). */
export function presetLook(preset, catalogs = {}) {
  return normalizeLook({ ...preset, hair: preset.hair === 'none' ? null : preset.hair }, catalogs).look;
}

/**
 * A saved appearance cleaned against what the game ships (catalogs as for normalizeLook). Returns null when `data` is not
 * an appearance (absent, older save, other version): the caller keeps or restores the preset look.
 */
export function decodeAppearance(data, catalogs = {}) {
  if (!data || typeof data !== 'object' || data.version !== APPEARANCE_VERSION || !data.look) return null;
  const { look, problems } = normalizeLook(data.look, catalogs);
  const owned = [];
  for (const id of Array.isArray(data.owned) ? data.owned : []) {
    if (typeof id === 'string' && (GARMENTS[id] || ACCESSORIES[id])) owned.push(id);
    else problems.push(`owned: unknown ${JSON.stringify(id)}`);
  }
  return { look, owned: [...new Set([...owned, ...startingOwned(look)])].sort(), problems };
}

/** The saved form. */
export function encodeAppearance(look, owned) {
  return { version: APPEARANCE_VERSION, look, owned: [...new Set(owned)].sort() };
}
