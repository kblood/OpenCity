// lod: generated levels of detail (the same model, fewer triangles). See simplify.js and tools/lod/README.md.
import { MeshoptSimplifier } from './meshopt_simplifier.module.js';
import { geometryLODs as lodsWith } from './simplify.js';

export { LOD_PROFILES, simplifyTriangles, triangleCount } from './simplify.js';
export { MeshoptSimplifier };

/** Resolves once the vendored simplifier's WebAssembly is ready. */
export const simplifierReady = () => MeshoptSimplifier.ready;

/** `geometryLODs(THREE, geometry, options)` with the vendored simplifier; await `simplifierReady()` first. */
export const geometryLODs = (THREE, geometry, options) => lodsWith(THREE, MeshoptSimplifier, geometry, options);
export { installMatrixCache, markRig, skipHidden, unmarkRig } from './matrix-cache.js';
export { hideBones } from './hide-bones.js';
