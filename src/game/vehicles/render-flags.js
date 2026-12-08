import { renderFlagsFromSearch } from '../../vendor/extensions/vehicle-render/flags.js';

// The page's query-string switches for the vehicle renderer (`?carVisual=box`, `?damageRig=off`, `?scratches=off`, and under
// `?test=1` the before/after opt-outs `vehicleBatch`, `vehiclePivots`, `vehicleLamps`, `vehicleMultiDraw`, `vehicleMerge` (off | 1), `nearGlass`, `damageWarmup`; `farGlass`).
// Read once at load, as the modules this replaced did.
export const vehicleRenderFlags = renderFlagsFromSearch(typeof location === 'undefined' ? '' : location.search);
