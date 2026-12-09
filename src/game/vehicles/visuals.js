import { SERVICES } from '../emergency/config.js';
import { createServiceKit } from '../emergency/visuals.js';
import { createVehicleRenderer } from '../../vendor/extensions/vehicle-render/renderer.js';
import { PARKING_WEIGHTS, vehicleModel } from './catalog.js';
import { vehicleDamageRigs } from './damage-rigs.js';
import { vehicleRenderFlags } from './render-flags.js';
import { PROCEDURAL, proceduralVisual } from './procedural.js';
import * as THREE from 'three';

// The vehicle renderer (loading, batching, damage visuals, the dent queue, debris, scratches) is the GameSystems vehicle-render
// extension. This is the game's wiring: its model catalog, damage rigs, emergency light bars and page switches.
const simplifyFarWheels = (modelId, lod) => modelId === 'aster_sedan' && lod === 2;

// An emergency vehicle (a model plus its service paint) carries a light bar kit.
function serviceKit(modelId, paint, definition) {
  const service = Object.keys(SERVICES).find(role => SERVICES[role].modelId === modelId && SERVICES[role].paint === paint);
  return service ? createServiceKit(service, definition.dimensionsM) : null;
}

export function cacheVehicleModels(baseURL, onLOD, options) {
  const renderer = createVehicleRenderer(baseURL, onLOD, {
    ...options,
    resolveModel: vehicleModel,
    warmModelIds: () => PARKING_WEIGHTS.map(([id]) => id),
    rigs: vehicleDamageRigs,
    serviceKit,
    simplifyFarWheels,
    flags: vehicleRenderFlags,
  });
  // Models built in code (the city bus) load no file: their visual is an anchor and the bus fleet draws them (procedural.js).
  const create = renderer.create;
  renderer.create = (modelId, paint, parent, onReady, quality, impacts, replay, id) => PROCEDURAL.has(modelId) ?
    proceduralVisual(THREE, { modelId, paint, parent, onReady, id, replay }) : create(modelId, paint, parent, onReady, quality, impacts, replay, id);
  return renderer;
}
