import { SERVICES } from '../emergency/config.js';
import { createServiceKit } from '../emergency/visuals.js';
import { createVehicleRenderer } from '../../vendor/extensions/vehicle-render/renderer.js';
import { PARKING_WEIGHTS, vehicleModel } from './catalog.js';
import { vehicleDamageRigs } from './damage-rigs.js';
import { vehicleRenderFlags } from './render-flags.js';
import { PROCEDURAL, proceduralVisual } from './procedural.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// The vehicle renderer (loading, batching, damage visuals, the dent queue, debris, scratches) is the GameSystems vehicle-render
// extension. This is the game's wiring: its model catalog, damage rigs, emergency light bars and page switches.

// An emergency vehicle (a model plus its service paint) carries a light bar kit.
function serviceKit(modelId, paint, definition) {
  const service = Object.keys(SERVICES).find(role => SERVICES[role].modelId === modelId && SERVICES[role].paint === paint);
  return service ? createServiceKit(service, definition.dimensionsM) : null;
}

// `?carLods=kit` serves the car LOD1/LOD2 meshes built by the GameSystems LOD kit (tools/lod, synced to vehicle-assets/lod-kit/)
// in place of the carkit exports, for the models the kit has built. LOD0 and every other model are unchanged. A/B switch only.
const KIT_LODS = /\/vehicle-assets\/((?:skarv_gt|linden_saloon)_lod[12]\.glb)$/;

/** A loader that maps the kit-built LOD files to vehicle-assets/lod-kit/ (or null when the page did not ask for them). */
function lodKitLoader(search = typeof location === 'undefined' ? '' : location.search) {
  if (new URLSearchParams(search).get('carLods') !== 'kit') return null;
  const gltf = new GLTFLoader();
  return { loadAsync: url => gltf.loadAsync(url.replace(KIT_LODS, '/vehicle-assets/lod-kit/$1')) };
}

export function cacheVehicleModels(baseURL, onLOD, options) {
  const loader = lodKitLoader();
  const renderer = createVehicleRenderer(baseURL, onLOD, {
    ...options,
    ...(loader ? { loader } : {}),
    resolveModel: vehicleModel,
    warmModelIds: () => PARKING_WEIGHTS.map(([id]) => id),
    rigs: vehicleDamageRigs,
    serviceKit,
    flags: vehicleRenderFlags,
  });
  // Models built in code (the city bus) load no file: their visual is an anchor and the bus fleet draws them (procedural.js).
  const create = renderer.create;
  renderer.create = (modelId, paint, parent, onReady, quality, impacts, replay, id) => PROCEDURAL.has(modelId) ?
    proceduralVisual(THREE, { modelId, paint, parent, onReady, id, replay }) : create(modelId, paint, parent, onReady, quality, impacts, replay, id);
  return renderer;
}
