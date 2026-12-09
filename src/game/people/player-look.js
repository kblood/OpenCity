// C16: the player's wardrobe and saved appearance. Wraps GameSystems character-cc createWardrobe() over the player's
// CharacterCreator avatar (docs/C16_WARDROBE_NOTES.md):
//
//   const look = createPlayerLook({ player, accessoriesURL });
//   await look.loadAccessories();                       // lazy: accessories.json (~140 kB gzip) on first need
//   await look.wardrobe.set('glasses', 'sunglasses');   // the full wardrobe API (slots, colours, makeup, wetness)
//   look.quote(before)  -> the bill for the changes since `before` (wardrobe-catalog.js quote; owned items are free)
//   look.own(ids)       -> mark bought items owned
//   look.capture()      -> { version, look, owned }  (look-save.js; written into save slots as `appearance`)
//   await look.restore(saved)   (null: back to the preset look and its items)
//   look.setWetness(level, { waterline })   C15 water hook: 0..1 wet up to a fraction of standing height; with `host`
//                       the look follows the player's `water:soaked` events by itself (wardrobe-catalog.js soakToWetness)
//   look.checkpointProvider()  -> { capture, prepareRestore } for a gamesystems checkpoint (the coming SaveService)
//
// Cost: the wardrobe makes nothing until something is worn; rigid accessories are a few hundred to 3k vertices on a
// bone, facial hair and makeup one skinned shell each. Every tier gets the same look (the player is always close).
import { createWardrobe } from '../../vendor/extensions/character-cc/wardrobe.js';
import { SLIDERS } from '../../vendor/extensions/character-cc/vendor/cc/character.js';
import { playerAvatar } from '../avatar-config.js';
import { accessoryIds, FACIAL_HAIR_STYLES, HAIR_STYLES, quote, soakToWetness, startingOwned } from './wardrobe-catalog.js';
import { decodeAppearance, encodeAppearance, presetLook } from './look-save.js';

const fetchJSON = async url => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
};

export function createPlayerLook({ player, accessoriesURL, host = null, preset = playerAvatar(), load = fetchJSON }) {
  const character = player.character;
  // The game owns this catalog object: it starts empty and is filled in place when accessories.json arrives, so the
  // wardrobe (which keeps the object) can exist from the start for wetness and garments at no download cost.
  const accessories = { version: 1, items: {} };
  const wardrobe = createWardrobe(character, { accessories });
  let loading = null, loaded = false, queue = Promise.resolve();
  const catalogs = () => ({ hairStyles: HAIR_STYLES, facialHair: FACIAL_HAIR_STYLES, clothing: character.clothing.catalog,
    accessories: loaded ? accessories : null, sliders: SLIDERS.map(slider => slider.id) });
  const start = presetLook(preset, catalogs());
  let owned = new Set(startingOwned(start));
  const offSoaked = host?.on('water:soaked', ({ id, regions } = {}) => {
    if (id && id !== 'player') return;
    const { level, waterline } = soakToWetness(regions);
    wardrobe.setWetness(level, { waterline });
  });

  function loadAccessories() {
    loading ??= load(accessoriesURL).then(json => {
      Object.assign(accessories.items, json.items);
      loaded = true;
      return accessories;
    }, error => { loading = null; throw error; });
    return loading;
  }
  /** Runs wardrobe changes one after another (a restore during a store visit waits for it). */
  function serial(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  return {
    wardrobe,
    get accessories() { return accessories; },
    get accessoriesLoaded() { return loaded; },
    loadAccessories,
    catalogs,
    serial,
    get owned() { return new Set(owned); },
    own(ids) { for (const id of ids) owned.add(id); },
    /** The bill for going from `before` to the current look. */
    quote(before, after = wardrobe.capture()) { return quote(before, after, owned); },
    capture() { return encodeAppearance(wardrobe.capture(), owned); },
    /** Puts a saved appearance on the player; null or an unreadable one restores the preset look and its items. */
    restore(data) {
      return serial(async () => {
        if (accessoryIds(data?.look).length) await loadAccessories();
        const decoded = decodeAppearance(data, catalogs());
        if (decoded?.problems.length) console.warn('appearance:', decoded.problems.join('; '));
        const look = decoded?.look ?? start;
        owned = new Set(decoded?.owned ?? startingOwned(start));
        await wardrobe.apply(look);
      });
    },
    setWetness(level, options) { wardrobe.setWetness(level, options); },
    /** A provider for a gamesystems checkpoint system (register('appearance', provider)). */
    checkpointProvider() {
      const api = this;
      return {
        capture: () => api.capture(),
        prepareRestore(saved) {
          if (saved !== null && saved !== undefined && (typeof saved !== 'object' || Array.isArray(saved))) throw new Error('Invalid saved appearance');
          return { commit() { api.restore(saved ?? null).catch(error => console.warn('appearance restore failed:', error)); }, notify() {} };
        },
      };
    },
    dispose() { offSoaked?.(); wardrobe.dispose(); },
  };
}
