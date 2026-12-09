// R7-4 facades for the legacy city: which facade each downtown block, house, shed, landmark and B9 shell gets. The kit
// (GameSystems extensions/facades) draws them on the batches the city already has, so this file only chooses numbers.
// `?facades=off` keeps the old flat window planes (the A/B baseline).
import { FLAGS, createFacades, facadeSpec, streetBit } from '../../vendor/extensions/facades/index.js';

export const facadesEnabled = (search = globalThis.location?.search) => new URLSearchParams(search ?? '').get('facades') !== 'off';

/** The atlas folder (tools/sync.mjs copies GameSystems export/facades there). */
const BASE = `${import.meta.env?.BASE_URL ?? '/'}facade-assets/`;

export function createCityFacades({ THREE, renderer, tier }) {
  return createFacades({ THREE, baseUrl: BASE, tier, renderer });
}

/** A small seeded generator from a position, so a building keeps its facade across sessions and tiles. */
function seededAt(x, z, salt = 0) {
  let h = Math.imul(Math.round(x * 8) ^ 0x2c1b3c6d, 0x297a2d39) ^ Math.imul(Math.round(z * 8) + salt * 977, 0x632be5ab);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  };
}
const between = (random, lo, hi) => lo + (hi - lo) * random();

/**
 * A downtown block building: brick, stucco or precast punched windows on walk-ups and mid-rises, office ribbon bands and
 * curtain walls on towers; shop fronts on the street faces of most ground floors. `block` gives the street sides.
 */
export function downtownFacade(building, block) {
  const random = seededAt(building.x, building.z, 1);
  const { height } = building;
  const roll = random();
  const kind = height >= 30 ? (roll < 0.6 ? 'curtain' : 'office')
    : height >= 14 ? (roll < 0.34 ? 'brick' : roll < 0.6 ? 'stucco' : roll < 0.84 ? 'office' : 'precast')
      : (roll < 0.45 ? 'brick' : roll < 0.8 ? 'stucco' : 'band');
  const street = streetBit(Math.sign(building.x - block.x), 0) | streetBit(0, Math.sign(building.z - block.z));
  const retail = height < 40 && random() < 0.78;
  const metal = random() < 0.4;
  const base = {
    seed: random(), wear: between(random, 0.3, 0.75), trim: between(random, 0.7, 0.95), lit: between(random, 0.28, 0.45),
    roof: 'membrane', parapet: building.cap ? 0.6 : 0.9,
  };
  const flags = street | (retail ? FLAGS.retail : 0);
  switch (kind) {
    case 'curtain': {
      // Towers differ in rhythm, not only in glass: mullion spacing and floor height come from a stream of the tower's own
      // (the shader adds its glass colour, mullion colour, split lites, fins or spandrel bands from the seed).
      const rhythm = seededAt(building.x, building.z, 12);
      const bay = [1.5, 1.8, 2.4, 3.0][Math.floor(rhythm() * 4)];
      const storey = [3.6, 3.8, 4.0, 4.2][Math.floor(rhythm() * 4)];
      return facadeSpec({ ...base, layer: 'concrete', scheme: 'curtain', flags: street, bay, storey, ground: 5.2,
        window: { width: bay, sill: 0, head: storey }, room: random() < 0.75 ? 'office' : 'hotel', lit: between(random, 0.34, 0.5) });
    }
    case 'office':
      return facadeSpec({ ...base, layer: 'concrete', scheme: 'ribbon', flags: flags | FLAGS.frameMetal, bay: between(random, 2.8, 3.2),
        storey: 3.5, ground: retail ? 5.4 : 4.0, window: { width: 3, sill: 0.95, head: 2.75 }, room: 'office' });
    case 'precast':
      return facadeSpec({ ...base, layer: 'concrete', scheme: 'punched', flags: flags | FLAGS.frameMetal, bay: 3.0, storey: 3.3,
        ground: retail ? 5.2 : 3.6, window: { width: 2.0, sill: 0.85, head: 2.55 }, room: 'office' });
    case 'band':
      return facadeSpec({ ...base, layer: 'stucco', scheme: 'ribbon', flags, bay: 3.2, storey: 3.1, ground: retail ? 5.0 : 3.4,
        window: { width: 3, sill: 0.9, head: 2.35 }, room: 'apartment' });
    case 'brick':
      return facadeSpec({ ...base, layer: 'brick', scheme: 'punched', flags: flags | (metal ? FLAGS.frameMetal : 0),
        bay: between(random, 3.0, 3.6), storey: 3.1, ground: retail ? 5.0 : 3.5,
        window: { width: between(random, 1.1, 1.4), sill: 0.85, head: 2.55 }, room: random() < 0.85 ? 'apartment' : 'hotel' });
    default:
      return facadeSpec({ ...base, layer: 'stucco', scheme: 'punched', flags: flags | (metal ? FLAGS.frameMetal : 0),
        bay: between(random, 3.3, 3.9), storey: 3.0, ground: retail ? 4.9 : 3.4,
        window: { width: between(random, 1.2, 1.5), sill: 0.85, head: 2.5 }, room: 'apartment' });
  }
}

/** The parapet cap on a downtown roof: the trim sheet's cornice on its sides, a membrane roof inside a concrete coping. */
export const copingFacade = building => facadeSpec({ layer: 'concrete', scheme: 'coping', seed: seededAt(building.x, building.z, 2)(),
  wear: 0.5, trim: 0.55, room: null, roof: 'membrane' });

/**
 * A suburban house: siding or stucco, windows drawn on the side and back walls (the front's door and two windows are
 * modelled), a tile roof. `facing` is +1/-1 along z.
 */
export function houseFacade(building) {
  const random = seededAt(building.x, building.z, 3);
  return facadeSpec({ layer: random() < 0.5 ? 'siding' : 'stucco', scheme: 'punched', seed: random(),
    flags: streetBit(0, building.facing) | FLAGS.blankStreet, bay: 3.4, storey: 3.0, ground: building.height, parapet: 0,
    window: { width: 1.15, sill: 0.95, head: 2.2 }, lit: 0.5, room: 'apartment', roof: 'roof-tile', wear: between(random, 0.25, 0.5),
    trim: 0.92 });
}

/** The modelled front windows of a house: glass onto a lived-in room. Its bottom edge is `sill` m above the floor. */
export const housePane = (building, side, sill) => facadeSpec({ layer: 'stucco', scheme: 'pane',
  seed: seededAt(building.x + side, building.z, 4)(), bay: 3.2, storey: 2.8, ground: sill, parapet: 4.5, lit: 0.55, room: 'apartment',
  roof: null, wear: 0.2 });

/** A house's pitched roof: tile slopes, painted timber gable ends. */
export const gableFacade = building => facadeSpec({ layer: 'siding', scheme: 'none', seed: seededAt(building.x, building.z, 5)(),
  roof: 'roof-tile', room: null, wear: 0.4 });

/** An industrial shed: ribbed metal, painted block or tilt-up concrete, roll-up doors on its street face, a clerestory band. */
export function shedFacade(building) {
  const random = seededAt(building.x, building.z, 6);
  const roll = random();
  return facadeSpec({ layer: roll < 0.5 ? 'metal-rib' : roll < 0.75 ? 'block' : 'concrete', scheme: 'industrial', seed: random(),
    flags: streetBit(0, building.facing ?? 1), bay: between(random, 5.6, 6.6), storey: 2.6, ground: Math.min(5.0, building.height - 0.6),
    parapet: 0.45, window: { width: 4, sill: 0.9, head: 2.4 }, lit: 0.25, room: 'storage', roof: 'membrane',
    wear: between(random, 0.45, 0.8), trim: 0.35 });
}

/** A shed's roof cap: a metal coping round a ribbed metal roof. */
export const shedCoping = building => facadeSpec({ layer: 'metal-rib', scheme: 'coping', seed: seededAt(building.x, building.z, 7)(),
  wear: 0.6, trim: 0.2, room: null, roof: 'metal-rib' });

const grey = hex => {
  const n = parseInt(String(hex).slice(1, 7), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return Math.max(r, g, b) - Math.min(r, g, b) < 22;
};

/**
 * A city structure: a B9/R7-3 shell box (its kit facade when the kit gave one, else a textured wall or slab), a business
 * lot's shell wall or roof slab (`shell`), or a dock container. Everything else (props, sidewalks, benches) stays plain.
 */
export function structureFacade(prop, district) {
  if (prop.facade !== undefined) return prop.facade;
  if (prop.shell === 'wall') {
    return facadeSpec({ layer: grey(prop.color) ? 'concrete' : 'stucco', scheme: 'none', flags: FLAGS.worldUV,
      seed: seededAt(prop.x, prop.z, 10)(), room: null, roof: 'membrane', wear: 0.55 });
  }
  if (prop.shell === 'roof') {
    return facadeSpec({ layer: 'concrete', scheme: 'coping', seed: seededAt(prop.x, prop.z, 11)(), wear: 0.5, trim: 0.55, room: null,
      roof: 'membrane' });
  }
  const { width, height, depth } = prop;
  if (prop.b9) {
    if (!prop.solid) return null;
    const thin = Math.min(width, depth);
    const seed = seededAt(prop.x, prop.z, 8)();
    if (thin <= 0.6 && height >= 1.2) {
      return facadeSpec({ layer: grey(prop.color) ? 'concrete' : 'stucco', scheme: 'none', flags: FLAGS.worldUV, seed, room: null,
        roof: grey(prop.color) ? 'concrete' : 'membrane', wear: 0.45 });
    }
    if (height <= 0.6 && width * depth >= 4) return facadeSpec({ layer: 'concrete', scheme: 'none', flags: FLAGS.worldUV, seed, room: null, roof: 'concrete', wear: 0.5 });
    // A building body (the motel's room block, an office): textured walls, a membrane roof. Its doors and windows are
    // the descriptor's own details.
    if (height >= 2.2 && width * depth >= 6) {
      return facadeSpec({ layer: grey(prop.color) ? 'concrete' : 'stucco', scheme: 'none', flags: FLAGS.worldUV, seed, room: null,
        roof: 'membrane', wear: 0.55 });
    }
    return null;
  }
  // Shipping containers on the docks: ribbed steel on their own box (the ribs line up with each container's edges).
  if (district === 'docks' && prop.solid && width > 2 && depth > 6 && height > 2) {
    return facadeSpec({ layer: 'metal-rib', scheme: 'none', seed: seededAt(prop.x, prop.z + prop.y, 9)(), room: null, roof: 'metal-rib', wear: 0.7 });
  }
  return null;
}

/** Landmark parts: the Ledger Needle's tower and crown get a curtain wall and ribbon bands; masts, cranes and stacks stay plain. */
export function landmarkFacade(name, part, index) {
  if (name !== 'Ledger Needle') return null;
  if (index === 0) return facadeSpec({ layer: 'concrete', scheme: 'curtain', seed: 0.37, bay: 1.6, storey: 3.7, ground: 5.2,
    parapet: 0.9, window: { width: 1.6, sill: 0, head: 3.7 }, room: 'office', lit: 0.5, roof: 'membrane', wear: 0.35, trim: 0.8 });
  if (index === 1) return facadeSpec({ layer: 'concrete', scheme: 'ribbon', seed: 0.61, flags: FLAGS.frameMetal, bay: 2.4, storey: 4.2,
    ground: 0, parapet: 0.6, window: { width: 2.4, sill: 1.0, head: 3.4 }, room: 'office', lit: 0.4, roof: 'membrane', wear: 0.35 });
  if (index === 2) return facadeSpec({ layer: 'concrete', scheme: 'coping', seed: 0.2, room: null, roof: 'membrane', wear: 0.3, trim: 0.5 });
  return null;
}

/**
 * Lighting for the glass: night 0..1, and the sky the windows reflect from the scene's own colours (linear).
 * `sky` is scene.background, `fog` scene.fog.color.
 */
export function facadeLighting(dark, sky, fog, target) {
  const day = 1 - dark;
  target.zenith ??= sky.clone();
  target.horizon ??= fog.clone();
  target.ground ??= fog.clone();
  target.zenith.copy(sky).multiplyScalar(0.85);
  target.zenith.b = Math.min(1, target.zenith.b * 1.12);
  target.horizon.copy(fog);
  target.ground.setRGB(0.09, 0.09, 0.095).multiplyScalar(0.25 + 0.75 * day);
  target.night = dark;
  return target;
}
