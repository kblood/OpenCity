// GameSystems fauna-view: cheap renderers for the fauna extension's animals. three.js is passed in by the host (no
// import), so the extension works with whichever three a game ships.
//
//   bird-mesh.js  buildBirdMesh(): procedural low-poly pigeon and gull (pure data, CC0 with this code)
//   birds.js      createBirdRenderer(): every bird of a species in one instanced draw; wings, head and legs posed on the GPU
//   leash.js      createLeashLines(): every leash in one draw (a thin strap), sagging when slack
// Reference: docs/fauna_system.md (Birds and leashes).
export { buildBirdMesh, BIRD_LOOKS } from './bird-mesh.js';
export { createBirdRenderer, morphFor, PIGEON_MORPHS } from './birds.js';
export { createLeashLines, leashCurve } from './leash.js';
