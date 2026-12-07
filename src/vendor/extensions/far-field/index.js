// far-field: the city past the near field, to the horizon. See README.md.
export { MACRO_CELL, boxVolumes, cellIndex, cellKey, descriptorVolumes, groupByCell, hash01, mass, seeded, volumeFacade } from './massing.js';
export { FACADE_PRESETS, PROFILES, deckAlong, fillRegion, insidePolygon, lightsAlong, polygonBounds, polylineDistance } from './region.js';
export { fbm, hillField, ringGrid, shadeRing, shoreline, valueNoise } from './terrain.js';
export { FAR_TIERS, createFarField, gableGeometry, planBatches, tierMasses } from './runtime.js';
export { FAR_FOG_MARK, farFogFactor, installFarFog, setFarFog } from './fog.js';
