# C12 Character variety — notes

GOALS row: **C16 Character variety** (briefed as "C12"; the row number C12 was already taken by the automatic quality tier
work and C15 is the water lane, so the file keeps the brief's name and the GOALS row uses the next free number).

## What a player now sees on a street

- **Both sexes with distinct body shapes.** Each tier's eight ambient pedestrian rigs are 4 female and 4 male CharacterCreator bodies, with
  MakeHuman age, weight, height and breast-size sliders. The rigs include a young woman in a dress, an older heavy bald man, and an
  elderly man in a trench coat. The four reserved rigs (officers, criminals, fares, passengers who climb out of cars) and the four
  driver rigs are mixed in the same way.
- **Skin.** Twelve tones from very light (`#ecc3a8`) to very deep (`#3b2519`). They are rolled per person and spread evenly across the range
  (see `tests/people-appearance.test.js`).
- **Hair.** Eight MakeHuman styles: short02, short04, afro01, bob02, long01, ponytail01, braid01, and bald. Colours come from black, browns,
  auburn, blond, and grey or white with age. Hair colour depends on skin tone and age, so a person's look holds together.
- **Clothes.** Rigs wear T-shirts, shirts, hoodies, jeans, shorts, a skirt, a dress, a jacket, a trench coat, boots and shoes.
  Each look draws from one of six palettes (denim, office, earth, street, summer, evening), assigned by role (top, bottom, outer,
  shoes), so the colours match.
- **Hats.** MakeHuman's CC0 fedora and cocked fedora appear on about 20–40 % of people with short hair or none (older people
  wear them more often), plus a peaked police cap (crown raised at the front, band and visor). A hat sits on the
  scalp, or on the hair where a bob or ponytail stands higher. It is lifted by up to 3.5 cm and widened to the hair, so the hair
  does not show through it.
- **Age, height, build.** Rigs run from a young adult to an elderly man. Far figures roll height (0.88–1.10), width (0.75–1.25) and hips.
- **Role outfits.** The police look (`UNIFORMS.police`) gives navy shirt (navy collar and cuffs), trousers, jacket and cap.
  Officers on foot (the reserved rigs dressed with `role: 'police'`), drivers of police cars and roadblock crews, and officers who
  climb out of cars all wear it.
- **The same person throughout.** The look the player sees in a driver's seat is the one the carjack puppet and the person who
  climbs out wear (`people/occupants.js`). When the seat's own rig is busy and another driver rig stands in, the stand-in takes
  that person's skin, hair colour and garment colours (`adoptLook`), cached per seat and rig, so nothing changes from frame to frame.
- **Player.** `?avatar=default|runner|suit|street` picks a preset from `PLAYER_PRESETS`. The default is the old avatar, unchanged.

## How it stays cheap (A7g rules)

| Layer | Variety source | Programs | Uploads |
|---|---|---|---|
| Rigs (pedestrians, drivers, puppets) | Fixed per slot: sex, hair mesh, garments, body sliders. Varies per recycle: skin, hair and garment colours, hat kind and colour | Unchanged: all colour work is material `color` or the shared `ccClothMask` program | None during play. Every rig is built and warmed at load, and `dressRig` only sets colours |
| Hats | 3 geometries shared by every rig, one `MeshStandardMaterial` each with a per-rig colour | +1 program (the hat material), warmed through `hatWarmRoot()` in `warmRoots` | Geometries uploaded once in the warm-up |
| Far silhouettes | Per-instance attributes: skin, trousers, legs and sleeves, hair and style, height, width, hips and garment | Unchanged: the batch's single program hides or reshapes parts in the vertex shader | One row per recycled person (the `figure.version` check) |
| Seated-driver proxies | Instance colours from the seat's look | Unchanged | `setColorAt` per new car |

Measured, uncapped (hardware D3D11, RTX 3080 Ti, same seed, `scripts/opencity-gpu-bench.mjs --uncapped`, frame p95 ms):

| Tier | walk before → after | crowd before → after | drive before → after |
|---|---|---|---|
| HIGH | 17.2 → 16.8 | 13.8 → 12.2 | 16.4 → 15.5 |
| MEDIUM | 15.1 → 9.3 | 10.7 → 9.5 | 11.2 → 10.3 |
| LOW | 7.3 → 5.4 | 7.6 → 5.0 | 15.0 → 11.2 |
| MINIMAL | 4.7 → 5.5 | 4.3 → 4.1 | 6.0 → 6.3 |

No frame got slower beyond run-to-run noise: MINIMAL walk and drive are within 1 ms. The faster after-runs are noise between runs,
not a speed-up from this work. Programs went 143 → 144 (the hat material), and `resourceDelta.programs` stays 0 in every sample. Reports are in
`test-results/c12/before/` and `test-results/c12/after/`.

## Code map

- `src/game/people/appearance.js` (pure, tested): tones, palettes, hair, hats, uniforms, the pedestrian, driver and officer casts,
  player presets, `rollLook`, `driverLook`, `adoptLook`, `castMatch`, `wardrobeFiles`.
- `src/game/people/dress.js`: `loadHats`, `prepareRig` (finds the tintable materials and mounts the hat on the head bone at the
  measured scalp top, or the hair top within 3.5 cm, scaled to the head or hair width), `dressRig`, `showHat`, `hatWarmRoot`.
- `src/game/people/occupants.js`: remembers the look each seat showed, so the carjack puppet and the person who climbs out wear
  the look the player saw through the window.
- `combat/pedestrian-batch.js`: the far figure, with part ids for hair, long hair, skirt or dress, and hat brim, plus instance attributes.
- `combat/pedestrians.js`, `city/life-view.js`, `vehicles/index.js`, `vehicles/car-actions.js` and `city/life.js` wire looks into
  pedestrians, drivers, carjack puppets and the hand-off when someone climbs out of a car.

## Provenance

- `public/assets/characters/licences.json` (machine-readable) and `public/assets/characters/CREDITS.md`, both generated by
  `node tools/character-credits.mjs` after `npm run sync`. All 26 shipped character assets are CC0-1.0 and none is CC-BY, so no
  attribution is required. The credits name the MakeHuman team anyway. The game has no credits screen yet; if one is added, read
  `licences.json` and list every entry where `ccBy` is set.
- The body, skins, eyes, hair and clothes are MakeHuman system assets (CC0), converted by CharacterCreator, whose generated GLBs are CC0
  under its LICENSE-NOTES.md "Generated files". The game's vendored converter code is from CharacterCreator's MIT commit `dc664c07`.
- The hats are MakeHuman `fedora01` and `fedora_cocked` (CC0), geometry only. `police_cap01` is new OpenCity work, CC0.

Before adding anything new, check sources in this order: MakeHuman/MPFB system assets (CC0), the sibling repos (CharacterCreator,
CharacterStudio, makehuman-js), then Quaternius, Kenney and OpenGameArt filtered to CC0, then CC-BY. Never use NC or ND licences.

## New asset, upstream candidate: `police_cap01`

- Sources: `assets-src/characters/police_cap01/` (`police_cap01.obj`, `.mhclo`, `.mhmat`), in MakeHuman's native clothes format,
  fitted to the hm08 base mesh and released as CC0 1.0 in the file headers.
- Generator: `node tools/character-hats.mjs [--mh <makehuman system assets>]`. It reads the fedoras from a MakeHuman asset folder
  (default: CharacterCreator's `build/mh_assets` cache), builds the cap, binds each cap vertex to the nearest fedora vertex's hm08
  triangle with an adjusted offset, copies the fedora's scale references, then writes the sources and the runtime
  `public/assets/characters/hats.json`.
- Shape (167 vertices): a band just above the brow, a crown that flares to a wide top plate in a saddle (raised at the front,
  lower at the back), and a visor angled down over the brow. The fedora's fitting gives the scalp under the hat (each vertex minus
  its offset lies on hm08). That scalp is longer than wide and sits ahead of the crown point, so the rings are centred 1.7 cm
  forward of it and the band clears the scalp by about 7 mm all round. A first version, centred on the crown point, let the
  forehead show through the front of the band. `test-results/c12/cap-fit.png` (local) overlays the cap on those scalp points.
- To offer it upstream (the user decides; **nothing has been submitted**):
  1. Open it in MakeHuman 1.x or MPFB 2 (Blender), with `assets-src/characters/police_cap01/` in the user data `clothes/` folder.
     Check the fit on several body shapes and fix any vertices that clip through the scalp.
  2. Add a diffuse texture and a thumbnail (`police_cap01.thumb`, 128×128), which the asset repository needs, and set `material`
     in the `.mhclo`.
  3. Submit through the MakeHuman community asset site (http://www.makehumancommunity.org, "Assets" upload, licence CC0) or as a
     pull request to https://github.com/makehumancommunity/makehuman-assets (or `community-assets`). Credit "OpenCity
     contributors".

## Verification

All GPU runs: hardware D3D11 on an RTX 3080 Ti, under the shared `.build-lock`, against a `vite build` of the working tree.

- Unit tests: `node --test` (1082 pass), including `tests/people-appearance.test.js` (8) and the updated `tests/pedestrian-batch.test.js`.
  CI steps lint, syntax, vendor and assets pass; ESLint has no warnings in the C12 files.
- Uncapped GPU bench, all four tiers (above), browser errors none.
- Traffic occupants (`scripts/traffic-occupants-smoke.mjs`), all four tiers: 450 samples, none bad (drivers drawn and posed in
  every model).
- B1 car entry, every case on every tier it runs on: entry and exit, bail-out, carjacks with passengers (front-passenger and
  rear-left doors), emergency, police extraction (an officer in uniform and cap pulls the player out, `b1-car-entry/MEDIUM-extraction-side.png`),
  interrupt, save and load, and the NPC carjack (`MEDIUM-npc-carjack-pull.png`: a bald thief pulls out a blonde long-haired
  driver). The NPC carjack's "far" refusals are crime-placement flakiness that the baseline build shows too (25 attempts there).
- Crime smoke: carjack, mugging and killed-on-foot pass.
- Combat smoke (`opencity-smoke.mjs --combat-only`), A/B on the baseline and the C12 builds: both pass all 7 checks (the
  pistol hit on a varied pedestrian, a woman with long hair in a dress, hit reaction and alarm; reload and pickup; weapon wheel
  and fire modes; aim frames on all four tiers; car knockdown, fire, wreck, hospital and respawn). Draw calls are identical per tier.
  One earlier run on the C12 build timed out at the weapon-wheel step after two passing checks, and it did not repeat.
- Real-key walk with chase-cam screenshots on HIGH, MEDIUM, LOW and MINIMAL: `test-results/c12/look/` (`*-mid.png`, `*-close-N.png`,
  zoomed crops `z-*.png`, `sheet-tiers.png`). Close-ups of near rigs and officers on foot at a wanted level: `test-results/c12/look2/`.
  Drivers through the window and officers at three stars on HIGH and LOW: `test-results/c12/look4/` (`sheet-drivers.png`: a red-haired woman at the wheel, the camera following the moving car; `sheet-officers.png`). The four player presets
  walking and close up: `test-results/c12/look3/`.

## Open items

- Skin realism is a tint over the one CharacterCreator skin texture. MakeHuman ships CC0 skin textures by ethnicity and age (african,
  asian and caucasian; young, middle-aged and old) that would look more real up close. Each one is a texture swap with its memory
  cost, so it should be a HIGH-only option.
- Faces: every rig of a sex shares one face shape. MakeHuman face targets (CC0) baked as a few morph targets per body would add
  variety without new programs.
- The rig cast is fixed per tier (8 ambient bodies). Swapping garments at run time is possible (the CharacterCreator clothing manager
  is uniform-only) but would load and upload new meshes, so it should be time-sliced and prewarmed before anyone tries it.
- Superseded by L1 (`docs/L1_LOD_NOTES.md`): the blocky far silhouettes and `pedestrian-batch.js` are gone; past the rig distance a person is a yaw-ring impostor photographed from their own rig.
