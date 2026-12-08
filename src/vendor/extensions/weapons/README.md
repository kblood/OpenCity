# weapons

One catalog of original weapons, attachments and finishes for every GameSystems consumer (OpenCity, Nightfall Contracts
WebXR and Godot, BladeArena, ZombieGame), plus the engine-free code that turns it into stats, ammunition state, a saved
loadout and three.js models with mounted parts. Design notes and per-project migration: `docs/weapons_system.md`.

## Files

| File | What it does |
| --- | --- |
| `catalog.json` | Source of truth (`gamesystems.weapons.v1`): ammunition, classes, weapons, attachments, finishes, material roles |
| `schema.js` | `validateCatalog`, `assertCatalog`, vocabularies (`SLOTS`, `FIRE_MODES`, …), the trademark denylist |
| `stats.js` | `indexCatalog`, `canMount`, `resolveWeapon` (weapon + mounted parts → effective stats), `statBars`, `compareBars` |
| `state.js` | `createWeaponState`: magazine, cylinder, tube or belt feeds; semi, burst, auto; per-round reloads that a shot can interrupt |
| `loadout.js` | `createLoadout`: owned weapons, bought parts, mounted parts and finishes; `serialize()` is the save format (a factory part the player removed is saved as `slot: null`, so it stays off after a load) |
| `three-models.js` | `createWeaponModels({ THREE, index, load })`: GLB instances, socket mounting, finishes as shared material variants |
| `tools/godot-catalog.mjs` | Writes the Godot `nightfall.weapon-catalog.v1` catalog from `catalog.json` (never edit that output by hand) |
| `tools/validate.mjs` | `node extensions/weapons/tools/validate.mjs` checks the catalog and the exported GLB report |

Runtime files import nothing outside this folder; three.js and the GLB loader are passed in.

## Use

```js
import catalogData from './vendor/extensions/weapons/catalog.json';
import { assertCatalog, indexCatalog, resolveWeapon, createWeaponState, createLoadout, createWeaponModels } from './vendor/extensions/weapons/index.js';

const index = indexCatalog(assertCatalog(catalogData));
const loadout = createLoadout(index, save?.loadout ?? null);
loadout.grant('kestrel');
loadout.addPart('kestrel', 'supp-pistol');
loadout.mount('kestrel', 'supp-pistol');
const stats = resolveWeapon(index, 'kestrel', loadout.attachments('kestrel')); // range, spread, sound.kind 'suppressed-pistol', …
const ammo = createWeaponState(stats);

const models = createWeaponModels({ THREE, index, load: url => gltfLoader.loadAsync(url), baseURL: '/weapon-assets/' });
await models.prepare(['kestrel']);
scene.add(await models.warmRoot());          // compile every program once, then remove it
const gun = await models.instance('kestrel');
gun.configure(loadout.attachments('kestrel'), loadout.finish('kestrel'));
gun.setMagazineStretch(stats.magazineStretch);
```

## Sound

Every firearm names a `sound.kind` and a `loudness` radius (metres); a suppressor names its own `sound` and scales the
loudness. The top-level `soundProfiles` map each kind to a gunshot bank, a mechanism (slide, carrier, cylinder, pump,
bolt) and layer gains for `extensions/gunshot-audio`. `resolveWeapon(...).sound.profile` is the resolved profile: a
suppressor swaps the blast but keeps the weapon's own mechanism. `validateCatalog` fails when a kind has no profile.

## Asset contract

Every weapon GLB is built by `scripts/bpy/weapons/*.py` and checked into `export/weapons/` with a `_lod1` twin.

- The contract is OpenCity `docs/W1_WEAPON_ANIMATION_NOTES.md` section 3, which uses the Nightfall Contracts names, so
  the Nightfall GLBs fit as they are. Metres, +Y up, -Z forward (muzzle, blade tip or striking end), +X to the shooter's
  right; no cant; sights on x = 0. Blades: edge toward -Y, spine +Y.
- Sockets are empty nodes named `attach_<name>`, direct children of the weapon root: `grip_primary` (centre of the grip
  cross-section at middle-finger height), `grip_support` (handguard centre; for pistols the left side of the grip at
  x = -0.025), `sight_rear`, `sight_front`, `muzzle` (bore exit), `stock` (butt plate centre, long guns),
  `magazine_well`, `magazine_insert`, `mechanism`, `holster`, and for melee `contact_base`, `contact_edge`,
  `contact_tip` (plus `grip_reverse` on knives). Identity rotation means "class default hand frame".
- W2 mounting sockets. Each attachment's origin is its mounting point and it is modelled in the weapon's axes, so it
  needs no offset:
  - `attach_optic`: on the top surface of the rail (or slide cut), at the centre of the mounting length. Optics extend +Y.
  - `attach_under`: on the bottom surface of the handguard rail. Grips extend -Y.
  - `attach_side`: on the outer surface of the right-hand rail. Lights and lasers extend along their local +X with the
    beam along -Z. Under a pistol's dust cover the socket is rotated -90 degrees about Z, so the same part hangs down.
  - `attach_stock_mount`: centre of the receiver's rear face. Stocks extend +Z.
  - Muzzle devices thread on at `attach_muzzle` (the bore exit) and extend -Z.
  - Rails are `wlib.rail()`: 21 mm wide, slot bars 10 mm apart; the top surface is the spine centre + 7.5 mm.
- A mounted part carries sockets with the weapon's own names when it changes them: a suppressor or brake has its own
  `attach_muzzle`, an optic `attach_sight_rear` and `attach_sight_front`, a vertical grip `attach_grip_support`, a stock
  `attach_stock`, and a light or laser `attach_emit`. `instance.socket(name)` returns the mounted one.
- Geometry a part replaces sits under a named node: `part_stock` (hidden when a stock is mounted) and
  `part_sight_folding` (a flip-up rear sight, hidden when an optic is mounted).
- Moving parts keep the Nightfall names: `part_magazine` (origin at the seated position, stretched along its +Y for
  extended magazines), `part_mechanism`, `part_trigger`, `part_selector`, `part_cylinder`, `part_pump`, `part_bolt`.
- Catalog fields W1 reads: `animClass`, `hands`, `holster`, `dimensions.mass` (W1's `massKg`), `firearm.recoil.vertical`
  and `.recovery`, `firearm.reload`, `firearm.mechanism_axis_local`, `firearm.magazine_insertion_axis_local`;
  `animProfile(index, id)` returns them in W1's flat shape.
- Materials use the Nightfall pack's five texture-free PBR names (`Steel_bead_blast`, `Steel_machined`,
  `Polymer_graphite`, `Rubber_grip`, `Ceramic_oxide`, plus `Wood_walnut` and `Paint_ivory` where used). Finishes change
  only colour, metalness and roughness of these roles, so a finish never needs a new shader program.
- Melee weapons converted from BladeArena keep their single material and their baked textures.

## Licence

Every entry carries `provenance` and `licence` (MIT, CC0-1.0 or CC-BY-4.0 only). All designs are original and fictional:
`validateCatalog` rejects names that contain a real make, model or accessory brand (`TRADEMARK_WORDS`).
