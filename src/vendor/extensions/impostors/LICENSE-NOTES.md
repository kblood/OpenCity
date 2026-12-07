# impostors: licence and origin

- The octahedral capture and run-time projection (`capture.js`: the atlas capture shaders and `renderTiles`; `octahedral.js`:
  the hemi-octahedral grid, sprite selection, plane basis and plane projection) are adapted from **three.ez
  octahedral-impostor** (`@three.ez/octahedron-imposter`, https://github.com/agargaro/octahedral-impostor at revision
  `ca0046a49fef8f8c75745a6e49e52752ef3cf8e3`, vendored in IWSDK `tools/assetctl/vendor/three-ez-impostor`), **MIT licence,
  Copyright (c) 2025 Andrea Gargaro**. The licence text is in `LICENSE-three-ez.txt`. The TypeScript was rewritten as plain
  JavaScript and changed: instancing with yaw, normals in the model's frame, part classes (paint tint, lamps) in the normal
  target's alpha, a dithered cross-fade, a straight-down view fix, skinned/morphed capture, and the yaw-ring variant.
- Everything else (`yaw-ring.js`, `index.js`, the part classes and the instanced batches): GameSystems, MIT (see
  `GameSystems/LICENSE`).
