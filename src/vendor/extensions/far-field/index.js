// far-field: the city past the near field, to the horizon. See README.md.
export { MACRO_CELL, boxVolumes, cellIndex, cellKey, descriptorVolumes, groupByCell, hash01, mass, seeded, volumeFacade } from './massing.js';
export { FACADE_PRESETS, FORM_HEIGHT, PROFILES, deckAlong, fillRegion, insidePolygon, lightsAlong, nodeInfluence, polygonBounds, polylineDistance, treeClump } from './region.js';
export { fbm, hillField, ringGrid, shadeRing, shoreline, valueNoise } from './terrain.js';
export { FAR_TIERS, LIGHT_TONES, SKY_ROWS, SKY_TOP, createFarField, skyBandTop, gableGeometry, lampTone, planBatches, tierMasses } from './runtime.js';
export { FAR_FOG_MARK, FAR_GROUND, FAR_HAZE_GLSL, farFogFactor, farGround, farThinning, hazeColor, installFarFog, setFarFog } from './fog.js';
export { BEACON_HEIGHT, FORMS, beaconsOf, landmarkMasses, towerMasses } from './forms.js';
