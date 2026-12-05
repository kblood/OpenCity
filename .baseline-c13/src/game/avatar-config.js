export const PLAYER_AVATAR = {
  sex: 'male',
  body: { height: 0.12, muscle: 0.22, age: 0.15 },
  outfit: ['jacket', 'jeans', 'boots'],
  hair: 'short04',
  skin: '#9e7059',
  hairColor: '#302622',
  colors: {
    jacket: { primary: '#b3733e', secondary: '#373e3b' },
    jeans: { primary: '#303b47' },
    boots: { primary: '#33312d' },
  },
};

// The provider adds default underwear when no outfit item occupies an underwear slot.
export function avatarAssetFiles({ hair, clothing }) {
  const style = hair.styles.find(({ id }) => id === PLAYER_AVATAR.hair);
  if (!style) throw new Error(`Contracts has no hair style "${PLAYER_AVATAR.hair}"`);
  const items = new Map(clothing.items.map(item => [item.id, item]));
  const outfit = PLAYER_AVATAR.outfit.map(id => requiredItem(items, id));
  const underwearSlots = clothing.underwearSlots ?? ['underwear'];
  if (!outfit.some(item => underwearSlots.includes(item.slot))) {
    outfit.push(...(clothing.defaultUnderwear?.[PLAYER_AVATAR.sex] ?? []).map(id => requiredItem(items, id)));
  }
  return [
    'asset_licenses.json', 'SYNCED.txt', 'base_body.glb', 'base_body.joints.json', 'hair.json', 'clothing.json',
    style.file, ...outfit.map(item => item.file),
  ];
}

function requiredItem(items, id) {
  const item = items.get(id);
  if (!item) throw new Error(`Contracts has no clothing item "${id}"`);
  return item;
}
