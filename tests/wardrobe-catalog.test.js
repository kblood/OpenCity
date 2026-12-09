import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACCESSORIES, ACCESSORY_COLORS, BARBER, DEPARTMENTS, FACIAL_HAIR_LABELS, FACIAL_HAIR_STYLES, GARMENTS, GARMENT_COLORS,
  HAIR_DYES, HAIR_STYLES, MAKEUP_SHADES, quote, soakToWetness, startingOwned, storeFiles } from '../src/game/people/wardrobe-catalog.js';
import { APPEARANCE_VERSION, decodeAppearance, encodeAppearance, presetLook } from '../src/game/people/look-save.js';
import { avatarAssetFiles } from '../src/game/avatar-config.js';
import { PLAYER_PRESETS } from '../src/game/people/appearance.js';
import { FACIAL_HAIR, MAKEUP_REGIONS } from '../src/vendor/extensions/character-cc/face.js';
import { GARMENT_SLOTS } from '../src/vendor/extensions/character-cc/wardrobe.js';
import { defaultLook } from '../src/vendor/extensions/character-cc/look.js';

const json = path => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const hair = json('public/avatar-assets/hair.json');
const clothing = json('public/avatar-assets/clothing.json');
const accessories = json('public/assets/characters/accessories.json');
const catalogs = { hairStyles: HAIR_STYLES, facialHair: FACIAL_HAIR_STYLES, clothing, accessories };
const HEX = /^#[0-9a-f]{6}$/i;
// GameSystems water SOAK_REGIONS (extensions/water/swim.js, C15): bands of standing height.
const SOAK_REGIONS = { feet: [0, 0.1], legs: [0.1, 0.52], torso: [0.52, 0.82], arms: [0.55, 0.85], head: [0.86, 1] };

const look = (changes = {}) => {
  const base = defaultLook('male');
  return { ...base, ...changes, outfit: { ...base.outfit, ...changes.outfit }, accessories: { ...changes.accessories },
    makeup: { ...changes.makeup } };
};
const worn = id => ({ id, colors: {} });

test('every item the stores sell exists in the shipped catalogs, in the slot it is sold for', () => {
  const styles = new Set(hair.styles.map(style => style.id));
  for (const id of HAIR_STYLES) assert.ok(styles.has(id), `hair ${id}`);
  const items = new Map(clothing.items.map(item => [item.id, item]));
  for (const [id, { slot }] of Object.entries(GARMENTS)) {
    assert.ok(items.has(id), `garment ${id}`);
    assert.equal(items.get(id).slot, GARMENT_SLOTS[slot], `${id} is sold as ${slot}`);
  }
  for (const [id, { slot }] of Object.entries(ACCESSORIES)) {
    assert.ok(accessories.items[id], `accessory ${id}`);
    assert.equal(accessories.items[id].slot, slot, `${id} is sold as ${slot}`);
    assert.match(accessories.items[id].license, /^CC0/, `${id} is CC0`);
  }
  assert.ok(!ACCESSORIES.hat_police, 'the police cap is not for sale');
  assert.deepEqual([...FACIAL_HAIR_STYLES].sort(), Object.keys(FACIAL_HAIR).sort());
  for (const id of FACIAL_HAIR_STYLES) assert.ok(FACIAL_HAIR_LABELS[id], `label for ${id}`);
  assert.deepEqual(Object.keys(MAKEUP_SHADES).sort(), [...MAKEUP_REGIONS].sort());
  for (const slot of new Set([...Object.values(GARMENTS), ...Object.values(ACCESSORIES)].map(item => item.slot))) {
    assert.ok(DEPARTMENTS.some(department => department.slot === slot), `a department sells ${slot}`);
  }
  for (const [, hex] of [...GARMENT_COLORS, ...ACCESSORY_COLORS, ...HAIR_DYES,
    ...Object.values(MAKEUP_SHADES).flatMap(region => region.shades)]) assert.match(hex, HEX);
  for (const price of [...Object.values(GARMENTS), ...Object.values(ACCESSORIES)].map(item => item.price).concat(Object.values(BARBER))) {
    assert.ok(Number.isInteger(price) && price > 0);
  }
});

test('the synced avatar assets include every style and garment the stores put on the player', () => {
  const files = avatarAssetFiles({ hair, clothing });
  for (const id of storeFiles().hair) assert.ok(files.includes(hair.styles.find(style => style.id === id).file), id);
  for (const id of storeFiles().clothing) assert.ok(files.includes(clothing.items.find(item => item.id === id).file), id);
  assert.ok(files.includes('hair_bob01.glb'));
});

test('the bill charges new items and barber work; owned items, recolours and removals are free', () => {
  const before = look({ outfit: { top: worn('tshirt'), bottom: worn('jeans'), shoes: worn('shoes'), outer: null }, hair: { style: 'short02', color: '#3b2a1e' } });
  assert.deepEqual(quote(before, before, startingOwned(before)), { lines: [], total: 0, owns: [] });

  const owned = new Set(startingOwned(before));
  assert.deepEqual([...owned].sort(), ['jeans', 'shoes', 'tshirt']);
  const recoloured = look({ ...before, outfit: { ...before.outfit, top: { id: 'tshirt', colors: { primary: '#9a4a2c' } }, shoes: null } });
  assert.equal(quote(before, recoloured, owned).total, 0, 'recolour and take off');

  const shopping = look({ ...before, outfit: { ...before.outfit, outer: worn('jacket') },
    accessories: { helmet: worn('helmet_fullface'), glasses: worn('sunglasses'), hat: worn('hat_police') } });
  const bill = quote(before, shopping, owned);
  assert.deepEqual(bill.owns, ['jacket', 'helmet_fullface', 'sunglasses'], 'the police cap is never sold');
  assert.equal(bill.total, GARMENTS.jacket.price + ACCESSORIES.helmet_fullface.price + ACCESSORIES.sunglasses.price);
  assert.equal(quote(before, shopping, [...owned, ...bill.owns]).total, 0, 'bought items are free to wear again');

  const dress = look({ ...before, outfit: { top: worn('dress'), bottom: worn('dress'), shoes: worn('shoes'), outer: null } });
  assert.deepEqual(quote(before, dress, owned).lines, [{ kind: 'garment', id: 'dress', price: GARMENTS.dress.price }], 'a dress is one item');

  const barber = look({ ...before, hair: { style: 'afro01', color: '#4f2240' }, facialHair: { style: 'goatee', color: '#2a1a12' },
    makeup: { lips: { color: '#a3303f', amount: 0.85 }, lids: { color: '#2e2a2c', amount: 0 } } });
  assert.deepEqual(quote(before, barber, owned).lines.map(line => line.kind), ['haircut', 'dye', 'beard', 'beardDye', 'makeup']);
  assert.equal(quote(before, barber, owned).total, BARBER.haircut + BARBER.dye + BARBER.beard + BARBER.beardDye + BARBER.makeup);
  const shaved = look({ ...barber, hair: { style: null, color: '#4f2240' }, facialHair: { style: null, color: '#2a1a12' }, makeup: {} });
  assert.deepEqual(quote(barber, shaved, owned).lines.map(line => line.kind), ['headShave', 'shave'], 'removing makeup is free');
  assert.deepEqual(quote(barber, look({ ...barber, hair: { style: 'afro01', color: '#1f4f55' } }), owned).lines.map(line => line.kind), ['dye']);
});

test('a saved appearance round-trips and decodes tolerantly', () => {
  const preset = presetLook(PLAYER_PRESETS.default, catalogs);
  assert.equal(preset.outfit.outer?.id, 'jacket', 'the courier wears a jacket');
  assert.equal(preset.hair.style, 'short04');
  assert.deepEqual(startingOwned(preset).sort(), ['boots', 'jacket', 'jeans']);
  const wearing = { ...preset, accessories: { helmet: worn('helmet_open') }, facialHair: { style: 'stubble', color: '#2a1a12' } };
  const saved = encodeAppearance(wearing, ['boots', 'boots', 'watch']);
  assert.equal(saved.version, APPEARANCE_VERSION);
  assert.deepEqual(saved.owned, ['boots', 'watch']);
  const decoded = decodeAppearance(JSON.parse(JSON.stringify(saved)), catalogs);
  assert.deepEqual(decoded.problems, []);
  assert.equal(decoded.look.accessories.helmet.id, 'helmet_open');
  assert.equal(decoded.look.facialHair.style, 'stubble');
  assert.ok(decoded.owned.includes('helmet_open') && decoded.owned.includes('watch'), 'worn items count as owned');

  for (const data of [null, undefined, 7, 'x', {}, { version: 99, look: wearing }, { version: APPEARANCE_VERSION }]) {
    assert.equal(decodeAppearance(data, catalogs), null, JSON.stringify(data));
  }
  const stale = decodeAppearance({ version: APPEARANCE_VERSION, look: { ...wearing, accessories: { hat: worn('top_hat') } },
    owned: ['jetpack', 4, 'watch'] }, catalogs);
  assert.equal(stale.look.accessories.hat ?? null, null, 'an item the game no longer ships is dropped');
  assert.ok(stale.owned.includes('watch') && !stale.owned.includes('jetpack'));
  assert.ok(stale.problems.length >= 3, stale.problems.join('; '));
});

test('C15 soaking becomes one wetness level and the waterline it reaches', () => {
  assert.deepEqual(soakToWetness({}), { level: 0, waterline: 0 });
  assert.deepEqual(soakToWetness(null), { level: 0, waterline: 0 });
  for (const [name, [, top]] of Object.entries(SOAK_REGIONS)) {
    assert.deepEqual(soakToWetness({ [name]: 1 }), { level: 1, waterline: top }, name);
  }
  assert.deepEqual(soakToWetness({ feet: 1, legs: 1, torso: 0.3, arms: 0.2, head: 0 }), { level: 1, waterline: 0.52 }, 'waded to the hips');
  assert.deepEqual(soakToWetness({ feet: 1, legs: 1, torso: 1, arms: 1, head: 0.9 }), { level: 1, waterline: 1 }, 'swum');
  assert.deepEqual(soakToWetness({ torso: 0.2, arms: 0.2, head: 0.2 }), { level: 0.2, waterline: 1 }, 'rain');
  assert.deepEqual(soakToWetness({ feet: 7, legs: 'x' }), { level: 1, waterline: 0.1 });
});
