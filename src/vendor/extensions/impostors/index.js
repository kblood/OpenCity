// impostors: far-distance stand-ins photographed from the real models (see capture.js, octahedral.js, yaw-ring.js).
export { PART, IMPOSTOR_PART_GLSL, withCaptureMaterials, compileCapture, createAtlasTarget, renderTiles, atlasBytes, DITHER_GLSL } from './capture.js';
export { bakeOctahedral, createOctahedralMaterial, createOctahedralImpostors, hemiOctaGridToDir } from './octahedral.js';
export { createYawRingAtlas, createYawRingMaterial, createYawRingImpostors } from './yaw-ring.js';
