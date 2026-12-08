import { SERVICES } from '../emergency/config.js';
import { createServiceKit } from '../emergency/visuals.js';
import { createVehicleRenderer } from '../../vendor/extensions/vehicle-render/renderer.js';
import { PARKING_WEIGHTS, vehicleModel } from './catalog.js';
import { vehicleDamageRigs } from './damage-rigs.js';
import { vehicleRenderFlags } from './render-flags.js';

// The vehicle renderer (loading, batching, damage visuals, the dent queue, debris, scratches) is the GameSystems vehicle-render
// extension. This is the game's wiring: its model catalog, damage rigs, emergency light bars and page switches.
const simplifyFarWheels = (modelId, lod) => modelId === 'aster_sedan' && lod === 2;

// An emergency vehicle (a model plus its service paint) carries a light bar kit.
function serviceKit(modelId, paint, definition) {
  const service = Object.keys(SERVICES).find(role => SERVICES[role].modelId === modelId && SERVICES[role].paint === paint);
  return service ? createServiceKit(service, definition.dimensionsM) : null;
}

export function cacheVehicleModels(baseURL, onLOD, options) {
  return createVehicleRenderer(baseURL, onLOD, {
    ...options,
    resolveModel: vehicleModel,
    warmModelIds: () => PARKING_WEIGHTS.map(([id]) => id),
    rigs: vehicleDamageRigs,
    serviceKit,
    simplifyFarWheels,
    flags: vehicleRenderFlags,
  });
}
