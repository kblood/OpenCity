import test from 'node:test';
import assert from 'node:assert/strict';
import { DRIVER_CAST, PEDESTRIAN_CAST, PLAYER_PRESETS, SKIN_TONES, UNIFORMS, castOptions, driverLook, lookRandom, rollLook,
  wardrobeFiles } from '../src/game/people/appearance.js';

const luminance = hex => {
  const value = parseInt(hex.slice(1), 16);
  return 0.2126 * (value >> 16) + 0.7152 * (value >> 8 & 255) + 0.0722 * (value & 255);
};

test('the pedestrian and driver casts mix both sexes, hair styles and garments', () => {
  for (const cast of [PEDESTRIAN_CAST.slice(0, 8), DRIVER_CAST]) {
    assert.ok(cast.some(entry => entry.sex === 'female') && cast.some(entry => entry.sex === 'male'));
    assert.ok(cast.some(entry => entry.hair === 'none'), 'someone is bald');
  }
  const ambient = PEDESTRIAN_CAST.slice(0, 8);
  assert.equal(new Set(ambient.map(entry => entry.hair)).size, 8);
  for (const garment of ['dress', 'skirt', 'shorts', 'jacket', 'trenchcoat', 'hoodie', 'boots']) {
    assert.ok(ambient.some(entry => entry.outfit.includes(garment)), garment);
  }
  const heights = ambient.map(entry => entry.body.height ?? 0);
  assert.ok(Math.max(...heights) - Math.min(...heights) >= 0.8, 'heights vary');
});

test('looks span the skin tone range and are deterministic per seed', () => {
  const tones = new Set();
  for (let seed = 1; seed < 400; seed++) tones.add(rollLook(lookRandom(seed)).skin);
  assert.equal(tones.size, SKIN_TONES.length);
  assert.ok(luminance(SKIN_TONES[0]) - luminance(SKIN_TONES.at(-1)) > 150, 'light to deep');
  assert.deepEqual(rollLook(lookRandom(42)), rollLook(lookRandom(42)));
});

test('free silhouettes roll both sexes, skirts, dresses, bald heads and hats', () => {
  const looks = Array.from({ length: 600 }, (_, i) => rollLook(lookRandom(i + 7)));
  const share = predicate => looks.filter(predicate).length / looks.length;
  assert.ok(Math.abs(share(look => look.sex === 'female') - 0.5) < 0.08);
  assert.ok(share(look => look.silhouette.skirt === 1) > 0.05);
  assert.ok(share(look => look.silhouette.skirt === 2) > 0.05);
  assert.ok(share(look => look.silhouette.hairStyle === 0) > 0.05);
  assert.ok(share(look => look.silhouette.hairStyle === 3) > 0.04);
  for (const look of looks) {
    assert.ok(look.silhouette.height > 0.85 && look.silhouette.height < 1.12);
    assert.ok(look.silhouette.width > 0.7 && look.silhouette.width < 1.3);
  }
});

test('a recoloured rig keeps its garments and the police role wears the uniform', () => {
  const cast = PEDESTRIAN_CAST[8];
  const civilian = rollLook(lookRandom(3), cast);
  assert.deepEqual(Object.keys(civilian.colors).sort(), [...cast.outfit].sort());
  const officer = rollLook(lookRandom(3), cast, 'police');
  assert.equal(officer.colors.shirt.primary, UNIFORMS.police.top);
  assert.equal(officer.colors.jeans.primary, UNIFORMS.police.bottom);
  assert.equal(officer.hat.kind, 'police');
  assert.equal(officer.silhouette.hairStyle, 3);
});

test('driver looks are stable per car and use every driver rig', () => {
  assert.deepEqual(driverLook('traffic-12'), driverLook('traffic-12'));
  const casts = new Set(Array.from({ length: 64 }, (_, i) => driverLook(`traffic-${i}:driver`).cast));
  assert.equal(casts.size, DRIVER_CAST.length);
  const forced = driverLook('traffic-3:driver', 'police', 2);
  assert.equal(forced.cast, 2);
  assert.deepEqual(Object.keys(forced.colors).sort(), [...DRIVER_CAST[2].outfit].sort());
  assert.equal(forced.hat.kind, 'police');
});

test('cast options and the wardrobe cover every rig and preset', () => {
  const options = castOptions(PEDESTRIAN_CAST[3]);
  assert.equal(options.hair, null);
  assert.ok(options.body.age > 0.4);
  const files = wardrobeFiles();
  for (const entry of [...PEDESTRIAN_CAST, ...DRIVER_CAST, ...Object.values(PLAYER_PRESETS)]) {
    for (const id of entry.outfit) assert.ok(files.clothing.includes(id), id);
    if (entry.hair !== 'none') assert.ok(files.hair.includes(entry.hair), entry.hair);
  }
  assert.deepEqual(files.sexes, ['female', 'male']);
});

test('an adopted look keeps the skin, hair colour and garment colours of the original', async () => {
  const { adoptLook, castMatch } = await import('../src/game/people/appearance.js');
  const original = driverLook('traffic-9:driver');
  const target = PEDESTRIAN_CAST[1];
  const adopted = adoptLook(target, original);
  assert.equal(adopted.skin, original.skin);
  assert.equal(adopted.hairColor, original.hairColor);
  assert.equal(adopted.roles.top, original.roles.top);
  assert.deepEqual(Object.keys(adopted.colors).sort(), [...target.outfit].sort());
  assert.ok(castMatch(DRIVER_CAST[original.cast], original) === 3);
});

test('a seat hands its shown look to the carjack, and a stand-in rig keeps the same person', async () => {
  const { adoptLook, lookSeed } = await import('../src/game/people/appearance.js');
  const { forgetOccupants, noteOccupant, occupantLook } = await import('../src/game/people/occupants.js');
  const seat = driverLook('traffic-40:driver');
  assert.deepEqual(occupantLook('traffic-40', 'driver'), seat, 'unseen seats use their own look');
  const cast = (seat.cast + 1) % DRIVER_CAST.length;
  const standIn = { cast, ...adoptLook(DRIVER_CAST[cast], seat, lookSeed('traffic-40:driver')) };
  assert.equal(standIn.skin, seat.skin);
  assert.equal(standIn.hairColor, seat.hairColor);
  noteOccupant('traffic-40', 'driver', standIn);
  assert.equal(occupantLook('traffic-40', 'driver'), standIn);
  assert.equal(occupantLook('traffic-40', 'driver', 'police').hat.kind, 'police', 'a role change rolls the uniform');
  forgetOccupants('traffic-40');
  assert.deepEqual(occupantLook('traffic-40', 'driver'), seat);
});
