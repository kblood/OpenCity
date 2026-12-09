import { createVehicleBatches as createBatches } from '../../vendor/extensions/vehicle-render/batches.js';
import { vehicleRenderFlags } from './render-flags.js';

// The instanced vehicle batching lives in the GameSystems vehicle-render extension; the page switches are applied here.
export const batchVehicles = vehicleRenderFlags.batches;
export const createVehicleBatches = (scene, options = {}) => createBatches(scene, {
  enabled: vehicleRenderFlags.batches, sharedPivots: vehicleRenderFlags.mergePivots, sharedLamps: vehicleRenderFlags.mergeLamps,
  multiDraw: vehicleRenderFlags.multiDraw, ...options });
