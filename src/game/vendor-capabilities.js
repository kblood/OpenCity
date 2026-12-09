// Load-time checks of the vendored GameSystems objects the game drives (review action #1, lane R1).
// A missing ES export already fails when the module links; a missing METHOD on a returned object used to fail silently
// behind `?.()` (wet grip doing nothing when the vendor came from a branch without setSurfaceGrip). Each creation site
// calls requireVendor() once, so a stale or wrong-branch src/vendor stops the game at load with the full list of what is
// missing, instead of a feature quietly turning into a no-op.

/** The methods the game calls on each vendored object. Add a name here when the game starts calling it. */
export const VENDOR_API = Object.freeze({
  'vehicle-dynamics': Object.freeze(['add', 'addScratches', 'body', 'capture', 'clearScratches', 'damageBody', 'damageTire',
    'dispose', 'enter', 'exit', 'prepareRestore', 'releaseOccupant', 'remove', 'repairTires', 'seatPose', 'setBodyDamage',
    'setSurfaceGrip', 'setTier', 'state', 'step', 'wheelAt']),
  audio: Object.freeze(['dispose', 'play', 'preload', 'resume', 'setBusGain', 'setListener', 'setListenerRoom',
    'setMasterGain', 'setQuality', 'setVoiceLimit', 'startLoop', 'stats', 'step', 'stopAll', 'stopLoop', 'updateLoop']),
  'gunshot-audio': Object.freeze(['attach', 'detach', 'fire', 'preload', 'setEnvironment', 'setListener', 'setQuality', 'stats']),
  business: Object.freeze(['aim', 'bestToEat', 'buy', 'capture', 'dispose', 'driveThru', 'fuelPrice', 'get', 'grantLoot', 'list', 'menu',
    'pawnQuote', 'prepareRestore', 'pumpDamage', 'register', 'say', 'sell', 'setActive', 'setQuality', 'staff', 'status', 'threat', 'update', 'use']),
});

/** The names in `names` that `object` does not provide as functions. */
export function missingMethods(object, names) {
  return names.filter(name => typeof object?.[name] !== 'function');
}

export class VendorCapabilityError extends Error {
  constructor(label, missing) {
    super(`src/vendor is missing what the game needs from GameSystems ${label}: ${missing.join(', ')}. `
      + 'The vendor copy is stale or came from the wrong branch: run `npm run sync` against GameSystems main, '
      + 'or `node tools/fetch-vendor.mjs` in a clean clone, then check `node tools/sync.mjs --check`.');
    this.name = 'VendorCapabilityError';
    this.label = label;
    this.missing = missing;
  }
}

/** Throws a VendorCapabilityError listing every missing method; returns `object` so it can wrap a creation. */
export function requireVendor(label, object, names = VENDOR_API[label]) {
  if (!names) throw new Error(`requireVendor: no API list for "${label}"`);
  const missing = missingMethods(object, names);
  if (missing.length) throw new VendorCapabilityError(label, missing);
  return object;
}
