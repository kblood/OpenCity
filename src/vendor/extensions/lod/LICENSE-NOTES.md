# lod: licence and origin

- `meshopt_simplifier.module.js` is copied unchanged from **meshoptimizer 0.25.0** (`js/meshopt_simplifier.module.js`,
  npm `meshoptimizer@0.25.0`), MIT licence, Copyright (c) 2016-2025 Arseny Kapoulkine. The same build is used offline by
  `tools/lod` (from npm) and at run time here, so both produce the same levels.
- `simplify.js` and `index.js`: GameSystems, MIT (see `GameSystems/LICENSE`). The attribute weights, error bounds and the
  per-primitive approach follow IWSDK's `@iwsdk/assetctl` `lod` / `optimize` commands (MIT, same author as this repo).
