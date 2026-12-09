// World layout: a versioned, engine-free description of a large open world (land, water, districts, roads, rail,
// points of interest, terrain) split into shippable sections, plus the coordinate machinery a big world needs:
// a tile/cell grid with canonical indices, per-section per-tile seeds, a floating origin, section manifests and
// portals, raster measurements and validation, plus street cross-sections and a district-to-blocks-and-lots generator.
// Games supply generators, rendering and physics.
export { SCHEMA, ROAD_CLASSES, migrate, registerMigration } from './schema.js';
export { compileLayout, INLAND_WATER_KINDS } from './layout.js';
export { createGrid } from './grid.js';
export { createFloatingOrigin } from './origin.js';
export { tileSeed, hashParts, contentHash, stableStringify, fnv1a, mix32 } from './hash.js';
export { sectionCoverage, findPortals, sectionContent, buildManifest, buildWorldIndex, cmpSection } from './sections.js';
export { sampleAreas, sampleCoverage, coverageAnchors, createGapField } from './sample.js';
export { validateLayout, DEFAULT_LIMITS } from './validate.js';
export {
  mulberry32, ellipse, cluster, shapesOf, bbox, pointInPolygon, polygonTest, segmentDistance, polylineDistance,
  polygonArea, polylineLength, walkPolyline,
} from './geometry.js';
export { STREET_PROFILES, DISTRICT_PROFILES, LANE_WIDTHS, BLOCK_LIMITS, ROW_SHARE_RANGE, SOURCES } from './profiles.js';
export { buildLaneNetwork, junctionControl, CLASS_RANK } from './lanes.js';
export { buildStreet, analyseSection, resolveSection, stripAt, offsetPolyline, rightOfWay, kerbToKerb } from './streets.js';
export { layoutDistrict, resolveProfile, profileRanges, districtSeed } from './blocks.js';
