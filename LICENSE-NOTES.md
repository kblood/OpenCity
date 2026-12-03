# Combat provenance

- `src/game/sound/recipes.js` is adapted from `NightfallContracts/src/weapons/audio.js` at `b635066`. OpenCity adds rifle, reload, impact, glass and explosion sounds to the existing weapon recipes.
- `src/game/combat/state.js` and `weapon-view.js` adapt desktop-relevant behavior from the same checkout’s `src/weapons/state.js`, `effects.js` and `model.js`. The GameSystems WebXR demo and ZombieGame pistol adapters informed the separation between shot resolution and presentation. OpenCity's two procedural meshes are original.
- `profiles.js` transcribes gameplay values from `NightfallContractsGodot/assets/weapons/catalog.json` at `ca0c01d` and the GameSystems `gs_weapon_catalog` defaults at `b7335a7`. OpenCity authors its desktop reload durations, health damage and spread factor.
- The original procedural GameSystems audio samples used by OpenCity are listed in `public/audio/manifest.json`.
- The sync tool records the origin and hashes of the shared GameSystems extensions. The synced CharacterCreator avatar bundle retains its asset provenance in `asset_licenses.json`.

The adapted source and catalog definitions are distributed under the following MIT terms.

```text
MIT License

Copyright (c) 2026 Kasper Olesen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
