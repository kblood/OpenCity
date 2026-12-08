# C16 Wardrobe, barber and saved look — notes

GOALS row: **C16** (the character lane; see [C12_CHARACTER_NOTES.md](C12_CHARACTER_NOTES.md) for the variety work it builds on).
This closes the clothing item that C8 left open.

## What a player can now do

- **Thread & Tack Outfitters** (pink **C** on the map) is a walk-in kiosk on the west side of the central plaza. Walk into the
  fitting area and press the shop key (J). The player steps onto the fitting spot, faces the mirror, and the game pauses.
  - The scene is drawn through a mirror camera beside a side panel. On narrow or portrait screens the panel becomes a bottom sheet.
  - Ten departments: tops, jackets, bottoms, shoes, hats, helmets, glasses, necklaces, wrist and earrings.
  - Everything tried on is worn at once, in any of 12 garment colours (and a trim colour where the garment has one) or 8
    accessory colours.
  - The mirror frames the body for clothes and moves to the face for hats, helmets, glasses, necklaces and earrings.
- **Brass Comb Barbers** (green **✂**) is a smaller kiosk on the east side. It offers:
  - 8 haircuts, or shaved;
  - 11 hair dyes (the 8 natural colours plus plum, teal and rose);
  - 5 facial-hair styles (stubble, moustache, goatee, short beard, full beard) in any dye;
  - makeup: lips, eyes and cheeks, 3–4 shades each, or none.

  The barber takes a hat or helmet off when you sit down, so the cut shows in the mirror, and hands it back when you leave.
  Taking it off is free.
- **Buy** pays for what the basket lists. **Undo changes** puts back the look you walked in with (or your last purchase).
  **Leave** (or Esc) without buying also puts it back. Both shops refuse to sell while you are wanted.
- **Helmets** (open-face and full-face, ready for the motorcycle lane): a helmet hides the hat and hair, and the full-face one
  also hides glasses. The other tabs say "Hidden under the helmet" when something you wear there is covered.
- **The look persists**: the three save slots store it along with the clothes you own, so a reload brings both back.
- **Wet clothes (C15)**: when C15's swimmer reports `water:soaked`, the player's clothes, hair, beard and hat darken and turn
  glossy up to the waterline; skin turns glossy. They dry with the swimmer's own drying.

### Prices

| What | Price |
|---|---|
| T-shirt / long-sleeve shirt / hoodie / dress | $18 / $28 / $35 / $55 |
| Jacket / trench coat | $70 / $110 |
| Jeans / shorts / skirt | $32 / $16 / $26 |
| Shoes / boots | $36 / $48 |
| Baseball cap / beanie / bobble beanie / fedora (either) | $15 / $14 / $18 / $40 |
| Open-face / full-face helmet | $75 / $120 |
| Round or square glasses / sunglasses / aviators | $45 / $30 / $55 |
| Gold chain / pendant · wristwatch / bangle · stud / hoop earrings | $60 / $45 · $85 / $25 · $20 / $30 |
| Haircut / head shave · dye · beard / shave · beard colour · makeup (per region) | $25 / $10 · $20 · $15 / $8 · $10 · $12 |

Some changes are free:
- recolouring an item you own;
- taking things off;
- wearing something you own again.

The player starts out owning what the preset wears (the courier owns a jacket, jeans and boots). The police cap is not for sale.

## The wardrobe API (GameSystems `extensions/character-cc/wardrobe.js`, 2f8584b)

`createWardrobe(character, { accessories, facialHairStyles })` works on any character-cc character, the player or an NPC.

| Call | What it does |
|---|---|
| `slots` / `worn` / `hidden` / `options(slot)` | the slot table, what each slot wears, what is hidden under a helmet, and what a slot can take |
| `set(slot, id, colors)` | garments `top outer bottom shoes`, `hair`, and rigid `hat helmet glasses neck wrist ears` (null takes it off) |
| `setColor(slot, which, hex)` / `setHairColor(hex)` | recolour in place (uniforms only) |
| `setFacialHair(style, color)` | one skinned shell over the face regions (face.js `FACIAL_HAIR`) |
| `setMakeup({ lips, lids, cheeks })` | colour and amount per region on one skinned shell; amount 0 removes it |
| `setWetness(level, { waterline })` | material colour and roughness only, by height band |
| `capture()` / `apply(look)` | the saved form, `gamesystems.look.v1` (look.js `normalizeLook` reads v0 presets and drops unknown items with a report) |
| `refit()`, `preload({...})`, `onChange(cb)`, `dispose()` | refit accessories after body changes; preload variants hidden; change events |

Layering and clipping work like this:
- garments follow the catalog's rules (a dress fills top and bottom; a jacket conflicts with a hoodie);
- a hat sits on the hair (the crown is measured over the hair);
- a helmet hides what its item's `hides` lists;
- accessories are mounted on bones, fitted in the rest pose and refitted when the body, hair or outer garments change.

Crowd LOD and instancing are untouched. Far figures still vary by instance attributes, and the near-rig cast is unchanged.
The wardrobe is per character and is only created for the player.

## How OpenCity uses it

| File | Role |
|---|---|
| `src/game/people/wardrobe-catalog.js` | What is sold, departments, colours, prices, `quote(before, after, owned)`, `soakToWetness(regions)`, `storeFiles()`. Pure, with no vendor imports (avatar-config.js and so tools/sync.mjs import it in a clean clone). |
| `src/game/people/look-save.js` | `{ version: 1, look, owned }`; `decodeAppearance` is tolerant, so a save that names an item the game no longer ships still loads. |
| `src/game/people/player-look.js` | `createPlayerLook({ player, host, accessoriesURL })`: the player's wardrobe, owned items, `capture()`, `restore(saved)`, `setWetness`, `checkpointProvider()`, and the `water:soaked` listener. |
| `src/game/economy/outfitters.js` | The two shops: prompt, mirror camera and render loop (the main loop is paused), panel, basket, buy, undo and leave. Events: `wardrobe:open`, `wardrobe:purchase`, `wardrobe:close`. |
| `src/game/economy/locations.js`, `storefronts.js`, `style.css` | Kiosk positions, collision and dressing (mirror, racks, folded clothes, barber chair, pole); the panel and bottom-sheet styles. |
| `src/game/missions/saves.js`, `missions/index.js` | Slots carry `appearance` (optional; an unreadable one is dropped and loads the preset look). |
| `src/game/avatar-config.js` | Syncs every hair style and garment the stores can put on (adds `hair_bob01.glb`). |

### For the coming SaveService

```js
const provider = playerLook.checkpointProvider();   // { capture, prepareRestore(saved) -> { commit, notify } }
// e.g. B9's checkpoint register('appearance', provider) or B10's wallet.attach('appearance', provider)
```

`prepareRestore` throws on a malformed value and accepts null or an absent value (both restore the preset look). `commit`
applies the look in the background; garments and hair load lazily.

### For C15 (wet clothing)

Nothing more is needed: `createPlayerLook({ host })` listens to `water:soaked` (`id: 'player'`). `soakToWetness` turns the
five soak regions into one level and a waterline: the wettest region's level, wet up to the top of the highest band that is
at least half as wet. Rain, which soaks only the upper body, reads as a light soak to the head. An NPC that swims can call
`wardrobe.setWetness(level, { waterline })` directly.

## Cost

- An accessories.json of about 140 kB gzip, loaded on the first shop visit or when a save wears an accessory.
- A rigid accessory is a few hundred to 3,000 vertices on one bone. Facial hair and makeup are one skinned shell each.
  Garments and hair are the CharacterCreator GLBs, cached per character.
- Nothing changes for the crowd.
- While a shop is open, the mirror renders the paused scene once per frame through its own camera. Its near plane clips the
  back wall, so the camera sees through it.

## Provenance

All new assets are CC0, in MakeHuman format (`.mhclo` + `.obj`), under `assets-src/characters/`, and are generated by
`tools/character-accessories.mjs`:
- helmets, baseball cap, beanies;
- four glasses;
- chain, pendant, watch, bangle, two earrings.

Facial hair and makeup are procedural shells (GameSystems face.js and shell.js). Hair and garments are the existing
CharacterCreator MakeHuman CC0 assets. Every row is in `public/assets/characters/CREDITS.md` and `licences.json`
(`tools/character-credits.mjs`). Nothing was submitted upstream.

## Verification

- Unit tests: `tests/wardrobe-catalog.test.js` covers:
  - every sold id exists in the shipped catalogs, in its slot, and is CC0;
  - avatar-assets sync;
  - quote rules;
  - save round trip and tolerance;
  - soak mapping.
- `tests/missions.test.js` covers the slot `appearance` field.
- GameSystems `webxr-demo/tests/character-wardrobe.test.js` covers fit maths, slots, layering and hides, and look normalisation.
- `scripts/c16-wardrobe-smoke.mjs` plays as the player on HIGH, MEDIUM, LOW and MINIMAL:
  1. walks into Thread & Tack with real keys;
  2. tries on a mustard hoodie, shorts, shoes, aviators and an olive beanie, and buys them for $156;
  3. tries the full-face helmet (hair, hat and glasses hidden) and undoes it;
  4. walks into Brass Comb for an afro, plum dye, a full beard and smoky eyes, for $72;
  5. takes chase-camera and front photos on the plaza before and after.

  On HIGH it also saves in slot 2, reloads (the preset look comes back) and loads the slot (the bought look and the owned
  items come back). On the last tier it makes two identical fitting visits without buying (trench coat, full-face helmet,
  watch) and checks the second leaves nothing behind. It also checks that the street prompt is hidden in both shops and that
  the beanie comes off in the barber chair and is back on afterwards. Screenshots go to `test-results/c16-wardrobe/`.

### Results (2026-12-05, RTX 3080 Ti, ANGLE D3D11, 1280×800)

The smoke passed on HIGH, MEDIUM, LOW and MINIMAL. Every tier ran the same flow:
- $156 at the outfitter and $72 at the barber, so cash went from $350 to $122;
- the full-face helmet hid the hat, hair and glasses;
- undo removed it.

Slot 2 save → reload → load (HIGH) restored the look exactly, along with the 8 owned items
(`beanie boots hoodie jacket jeans shoes shorts sunglasses_aviator`).

| Street, chase camera | HIGH | MEDIUM | LOW | MINIMAL |
|---|---|---|---|---|
| Draw calls, preset → bought look | 398 → 415 | 246 → 252 | 152 → 158 | 104 → 129 * |

\* MINIMAL's "before" was taken while the page was still loading (3 fps). The beanie, aviators, beard and makeup are
four extra meshes on the player. HIGH draws them in its shadow passes as well. Garments are swapped, not added.

The street fps values in `report.json` come from a smoke and are capped; they are not a benchmark.

Repeat visit on MINIMAL, after the first visit and after the second:
- geometries 1053 → 1053;
- textures 594 → 594;
- programs 170 → 170;
- materials 373 → 364.

Nothing leaks: materials are per mount and disposed on unmount, and accessory and facial-hair geometry is cached.

There were no page errors from C16. The build also had 13 `ShaderMaterial` compile errors from the water lane's
materials (`Water(canal)`, `Water(sea)`, `WaterSplash`: `'toneMappingExposure' : redefinition`). The smoke lists them
apart, in `otherLanes`, and passes. Because of them the sea is invisible in the wading shot.

The wading check is report-only. Walking into the sea off the beach, the swimmer reported a soak of 1 with the waterline at
the feet band (0.1) while the player stood 2.2 m below sea level. That number is C15's (`water:soaked` regions). The
wardrobe followed it.

## Open items

- NPCs: the API works on near rigs, but the city's crowd does not roll beards, glasses or jewellery yet. They would be
  prewarmed variants per rig (`wardrobe.preload`), switched by visibility, so they cost no new programs during play.
- More hairstyles need the CharacterCreator pipeline (MakeHuman CC0 hair → GLB). The barber offers the 8 the game ships.
- The accessories are original, approximate CC0 shapes. A helmet modelled for the motorcycle lane could replace the
  generated ones without changing the format.
- The quicksave (legacy checkpoint) path does not carry the look; only the three save slots do, until the SaveService
  registers `checkpointProvider()`.
- Of the accessories only head-worn ones (hats, helmets) react to wetness; glasses and jewellery stay as they are.
- C15: in the build tested, the water materials did not compile, and wading reported only the feet as soaked. Recheck the
  wet look once C15 lands.
- There is no uncapped frame-time bench of the bought look. The cost is the four extra meshes counted above.
