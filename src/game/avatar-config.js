import { PLAYER_PRESETS, wardrobeFiles } from './people/appearance.js';
import { storeFiles } from './people/wardrobe-catalog.js';

export const PLAYER_AVATAR = PLAYER_PRESETS.default;

/** The player's avatar: `?avatar=default|runner|suit|street` (C12), else the default courier. */
export function playerAvatar(search = globalThis.location?.search ?? '') {
  return PLAYER_PRESETS[new URLSearchParams(search).get('avatar')] ?? PLAYER_AVATAR;
}

// Every hair style and garment the player presets and the city's people wear, everything the outfitters and the barber
// sell (C16), plus the default underwear of each sex (the provider adds it when no outfit item occupies an underwear slot).
export function avatarAssetFiles({ hair, clothing }) {
  const cast = wardrobeFiles(), store = storeFiles();
  const wardrobe = { ...cast, hair: [...new Set([...cast.hair, ...store.hair])].sort(),
    clothing: [...new Set([...cast.clothing, ...store.clothing])].sort() };
  const styles = wardrobe.hair.map(id => {
    const style = hair.styles.find(item => item.id === id);
    if (!style) throw new Error(`Contracts has no hair style "${id}"`);
    return style.file;
  });
  const items = new Map(clothing.items.map(item => [item.id, item]));
  const outfit = wardrobe.clothing.map(id => requiredItem(items, id));
  for (const sex of wardrobe.sexes) outfit.push(...(clothing.defaultUnderwear?.[sex] ?? []).map(id => requiredItem(items, id)));
  return [
    'asset_licenses.json', 'SYNCED.txt', 'base_body.glb', 'base_body.joints.json', 'hair.json', 'clothing.json',
    ...styles, ...outfit.map(item => item.file),
  ];
}

function requiredItem(items, id) {
  const item = items.get(id);
  if (!item) throw new Error(`Contracts has no clothing item "${id}"`);
  return item;
}
