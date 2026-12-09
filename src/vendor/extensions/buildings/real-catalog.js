// The real-size archetypes (R7-3) as catalog data. They live beside the legacy ARCHETYPES (catalog.js), never inside it:
// the toy-scale descriptors milestone 0.3 ships are unchanged, and a host chooses a profile by choosing an id.
// `enterable` is the default tier (real-scale.js ENTERABLE); a host or a mission may promote a building with the
// `enterable` generator option where the family supports it (house, warehouse, strip-centre bays).
import { ARCHETYPES } from './catalog.js';

export const REAL_ARCHETYPES = Object.freeze({
  'gas-station-real': { family: 'gas-station', profile: 'real', category: 'commercial', lot: [50, 45], businesses: ['convenience', 'fuel'], naming: 'fuel',
    enterable: 'full', label: 'Gas station, 280 m2 store, 24 m canopy' },
  'motel-real': { family: 'motel', profile: 'real', category: 'homes', lot: [60, 45], businesses: ['motel-office'], naming: 'motel-office',
    enterable: 'full', label: 'Two-storey L motel with pool' },
  'parking-garage-real': { family: 'parking-garage', profile: 'real', category: 'leisure', lot: [42, 62], businesses: ['parking'], naming: 'parking',
    enterable: 'full', label: 'Parking structure on a 36.6 m module' },
  'lockup-row-real': { family: 'lockup-garage', profile: 'real', category: 'garages', lot: [28, 12], businesses: [], naming: 'lockup-garage',
    enterable: 'full', label: 'Row of lock-up garages' },
  'warehouse-real': { family: 'warehouse', profile: 'real', category: 'industrial', lot: [104, 190], businesses: [], naming: 'warehouse',
    enterable: 'exterior', label: 'Distribution warehouse, 9.75 m clear, truck court' },
  'tower-real': { family: 'tower', profile: 'real', category: 'skyline', lot: [64, 76], businesses: [], naming: 'tower',
    enterable: 'lobby', label: 'Office tower: podium, shaft, lobby only' },
  'apartment-real': { family: 'apartment', profile: 'real', category: 'homes', lot: [56, 40], businesses: [], naming: 'apartment-block',
    enterable: 'lobby', label: 'Apartment block, 6 storeys over a lobby' },
  'strip-centre-real': { family: 'strip-centre', profile: 'real', category: 'commercial', lot: [150, 96], businesses: ['supermarket', 'convenience', 'cafe', 'pharmacy', 'nail-salon', 'laundromat', 'pizza', 'barber'],
    naming: 'strip-centre', enterable: 'full', label: 'Strip centre: inline bays and a supermarket anchor' },
  'supermarket-real': { family: 'supermarket', profile: 'real', category: 'commercial', lot: [100, 110], businesses: ['supermarket'], naming: 'supermarket',
    enterable: 'full', label: 'Supermarket, about 4,000 m2' },
  'house-real': { family: 'house', profile: 'real', category: 'homes', lot: [21, 37.5], businesses: [], naming: 'house',
    enterable: 'exterior', label: '210 m2 house with garage, lanai pool' },
});

/** Every archetype a host can place: the legacy kit and the real-size profile. */
export const ALL_ARCHETYPES = Object.freeze({ ...ARCHETYPES, ...REAL_ARCHETYPES });

/** The real-size id of a legacy archetype (gas-station -> gas-station-real), or null when there is none. */
export const realArchetypeOf = id => (REAL_ARCHETYPES[`${id}-real`] ? `${id}-real` : null);
