// Building kit: data-driven shells (catalog → grammar → generators), placement, a live runtime for doors, interiors,
// lights, business slots and spawn points, a property ledger and a sign atlas. Engine-free: a host turns descriptors
// into meshes and colliders. See README.md.
import { extension } from '../host/system.js';
import { ARCHETYPES, BUSINESS_TYPES } from './catalog.js';
import { generate } from './generators.js';
import { ALL_ARCHETYPES, REAL_ARCHETYPES } from './real-catalog.js';
import { REAL_GENERATORS, generateReal } from './real-generators.js';
import { placeDescriptor } from './layout.js';
import { createNamer, seeded } from './names.js';
import { createBuildingRuntime } from './runtime.js';

export * from './catalog.js';
export { DENIED, isAllowed, createNamer, seeded } from './names.js';
export { createShell, emptyDescriptor } from './grammar.js';
export * from './generators.js';
export { faceFrame, glaze, hollowWindow, wallPack } from './parts.js';
export * from './layout.js';
export * from './runtime.js';
export * from './property.js';
export * from './signs.js';
export * from './real-scale.js';
export * from './real-catalog.js';
export * from './real-generators.js';
export { bay, boxFaces, evenBays, face, facadeSpec, row, validateFacade, windowBay } from './real-facade.js';
export { envelope, glazingOf } from './real-envelope.js';

export const BUSINESS_SLOT_SCHEMA = 'gamesystems.business-slot.v1';
export const capabilities = Object.freeze({ id: 'buildings', archetypes: Object.keys(ARCHETYPES), businessTypes: BUSINESS_TYPES,
  businessSlot: BUSINESS_SLOT_SCHEMA, engineFree: true, realArchetypes: Object.keys(REAL_ARCHETYPES) });

/** FNV-1a, for stable per-site seeds from ids. */
export function hashId(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/**
 * Generate, name and place one site. `lot` is { x, y, z, yaw }; `namer` (from createNamer) keeps names unique across
 * a city; `options` go to the generator (kerb, edge, units, tiers, …).
 */
export function buildSite({ archetype, id, lot, seed = 1, namer = null, name = null, options = {} }) {
  const spec = ALL_ARCHETYPES[archetype];
  if (!spec) throw new RangeError(`Unknown archetype ${archetype}`);
  const random = seeded(hashId(id) ^ seed);
  const label = name ?? (namer ?? createNamer(random)).name(spec.naming ?? archetype);
  return placeDescriptor((REAL_GENERATORS[archetype] ? generateReal : generate)(archetype, id, { random, name: label, ...options }), lot);
}

export default options => extension('buildings', createBuildingRuntime, options);
