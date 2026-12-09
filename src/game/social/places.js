// V1: what a talk can point at, through systems that already exist. Directions and rumours set the map waypoint
// (navigation.set), a clerk's goodwill lowers that shop's kit markup for a while (businesses.discount), a gift goes to
// the wallet. Nothing here is a new system: it only reads the businesses, the economy locations and the police station.
import { economyLocations } from '../economy/locations.js';

const MEDICAL = /pharm|clinic|hospital|medic|chemist|drug/i;

/** Choose a place for the player: nearest few between min and max metres, skipping the last one given (pure; tested). */
export function pickPlace(places, at, { min = 12, max = 420, avoid = null, spread = 3, seed = 0 } = {}) {
  const ranked = [];
  for (const p of places) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) continue;
    const d = Math.hypot(p.x - at.x, p.z - at.z);
    if (d < min || d > max || (avoid && p.id === avoid)) continue;
    ranked.push([d, p]);
  }
  if (!ranked.length) return null;
  ranked.sort((a, b) => a[0] - b[0]);
  const pool = ranked.slice(0, spread);
  return pool[Math.abs(seed | 0) % pool.length][1];
}

/** Talk hooks for the social layer (talk.js). Getters, because the businesses and transit are made after the social layer. */
export function createTalkPlaces({ city, navigation, wallet, message = () => {}, businesses = () => null, transit = () => null,
  economy = () => null }) {
  let locations = null, lastRumour = null, turn = 0;
  const loc = () => {
    if (locations === null) { try { locations = economyLocations(city) ?? {}; } catch { locations = {}; } }
    return locations;
  };
  const named = () => businesses()?.places?.() ?? [];
  const fromArray = (p, id, name, type) => Array.isArray(p) && { id, name, type, x: p[0], z: p[2] };

  function candidates(to) {
    const l = loc();
    if (to === 'police') {
      const station = l.station?.position ?? l.station;
      return [fromArray(station, 'police-station', 'Police station', 'police')].filter(Boolean);
    }
    if (to === 'atm') {
      return [...named().filter(p => p.type === 'bank').map(p => ({ ...p, name: `${p.name} (cash machine)` })),
        ...(l.atms ?? []).map((p, i) => fromArray(p, `atm-${i}`, 'Cash machine', 'atm'))].filter(Boolean);
    }
    if (to === 'medical') {
      const care = named().filter(p => MEDICAL.test(`${p.type} ${p.name}`));
      if (care.length) return care;
    }
    const shops = named();
    if (shops.length) return shops;
    return (economy()?.getBlips?.() ?? []).filter(b => b.kind === 'store').map((b, i) => ({ id: b.id ?? `store-${i}`, name: 'Corner shop', type: 'store', x: b.x, z: b.z }));
  }

  function mark(place) {
    navigation.set({ x: place.x, z: place.z });
    return { label: place.name, point: { x: place.x, z: place.z } };
  }

  return {
    clerk: () => businesses()?.talkTarget?.() ?? null,
    passenger: () => transit()?.talkPassenger?.() ?? null,
    directions(to, at) {
      const place = pickPlace(candidates(to), at, { min: to === 'police' || to === 'atm' ? 0 : 12, seed: turn++ })
        ?? pickPlace(candidates(null), at, { min: 0, seed: turn++ });
      return place ? mark(place) : null;
    },
    rumour(at) {
      const place = pickPlace(named(), at, { min: 30, max: 600, avoid: lastRumour, spread: 4, seed: turn++ });
      if (!place) return null;
      lastRumour = place.id;
      return mark({ ...place, name: `a tip about ${place.name}` });
    },
    discount: (id, factor, seconds) => Boolean(businesses()?.discount?.(id, factor, seconds)),
    gift(amount) {
      if (!wallet || !(amount > 0)) return false;
      wallet.credit(amount);
      return true;
    },
    message,
  };
}
