// Switches the renderer reads. They are plain data so a host passes its own (OpenCity derives them from the page query string with
// `renderFlagsFromSearch`; a lab page or a test passes an object). Every default is the shipped behaviour.
export const DEFAULT_RENDER_FLAGS = Object.freeze({
  batches: true,        // instanced rendering of static and pivot parts (batches.js)
  mergePivots: true,    // several moving parts of a car share one draw through the pivot texture
  mergeLamps: true,     // lamp channels share one emission per car
  damageRigs: true,     // false: no per-model part descriptors, every car crumples through the generic path only
  carVisual: null,      // 'box' draws every car as a primitive box-car, 'raw' loads the unsplit `raw-vehicles/<id>.glb`
  farGlass: true,       // far-LOD windows become a see-through dark pane so occupants show
  nearGlass: true,      // tinted, sky-mirroring near glass
  warmDamage: true,     // pre-compile the scratch and cracked-glass shader variants while loading
  scratches: true,      // the shared paint-scratch system
});

/**
 * The flags a page's query string selects. `test=1` gates the opt-outs that exist only for before/after comparisons
 * (`vehicleBatch`, `vehiclePivots`, `vehicleLamps`, `nearGlass`, `damageWarmup`); `damageRig`, `carVisual`, `farGlass` and
 * `scratches` work without it, as they always did.
 */
export function renderFlagsFromSearch(search = '') {
  const params = new URLSearchParams(search);
  const test = params.get('test') === '1';
  return Object.freeze({
    batches: !test || params.get('vehicleBatch') !== 'off',
    mergePivots: !test || params.get('vehiclePivots') !== 'off',
    mergeLamps: !test || params.get('vehicleLamps') !== 'off',
    damageRigs: params.get('damageRig') !== 'off',
    carVisual: params.get('carVisual'),
    farGlass: params.get('farGlass') !== 'off',
    nearGlass: !test || params.get('nearGlass') !== 'off',
    warmDamage: !test || params.get('damageWarmup') !== 'off',
    scratches: params.get('scratches') !== 'off',
  });
}
