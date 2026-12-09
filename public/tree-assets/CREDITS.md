# Street tree assets

`oak-lod1.glb` and `conifer-lod1.glb` are the LOD1 levels of the Atlas desktop forest family (IWSDK, universe-atlas).

- Branch and leaf geometry: generated with EZ-Tree (https://github.com/dgreenheck/ez-tree), MIT, Copyright (c) 2024 Daniel Greenheck. The notice is in `LICENSE-EZ-TREE-MIT.txt` and must stay with the files.
- Bark and foliage textures and the material set-up: original authoring of this project's own tooling (assetctl tree family v7); no third-party photographs or textures.
- OpenCity prunes the crown base to 3 m at load (see `src/game/city/street-trees.js`); the files are otherwise unchanged.
