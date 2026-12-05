# W2: weapons library, attachments, arsenal and gun store

Lane W2 (Opus, with Sonnet and Opus sub-lanes) moved OpenCity's two hand-built guns onto one shared GameSystems
weapons library, grew the arsenal to 25 weapons with 17 attachments and finish sets, and added the gun store and
workbench. Assets follow W1's contract ([W1_WEAPON_ANIMATION_NOTES.md](W1_WEAPON_ANIMATION_NOTES.md) section 3); W1's
pose and animation code is untouched.

## 1. Where things live

| Piece | Where | Notes |
|---|---|---|
| Catalog, stats, loadout, state, model mounting | GameSystems `extensions/weapons/` → `src/vendor/extensions/weapons/` | Source of truth; engine-free. Design and migration notes: GameSystems `docs/weapons_system.md`. |
| Models | GameSystems `export/weapons/*.glb` → `public/weapon-assets/` (LOD0, `attachments.glb`, `validation.json`) | Built by `scripts/bpy/weapons/` (Blender 5.2). `tools/sync.mjs` copies them and records the commit in `vendor.lock.json`. |
| Arsenal | `src/game/combat/arsenal.js` | Loadout (owned weapons, parts, mounts, finishes), resolved combat profiles, ammo states, throwables, save v2 with the old two-gun migration, store prices. |
| Held view | `src/game/combat/weapon-view.js` | GLB instance per owned weapon (stand-in until it loads) hung in the weapon frame, mounting by socket, finishes, muzzle and emitter nodes, laser beam and dot, the one weapon SpotLight. `sockets(id)` gives W1's pose layer the socket table with the mounted parts. |
| Pose (W1) | `src/game/combat/index.js` `poseFor` | A firearm in the hand is a `weaponDescriptor` (vendor `weapon-pose`) built from the catalog entry and `view.sockets(id)`; the player's weapon-pose layer draws, aims, recoils and reloads it and `view.placeTransform` follows. Melee weapons and grenades stay on the wrist (`view.place`). |
| Grenades | `src/game/combat/throwables.js` | Four pooled meshes made at activation; 120 Hz ballistic steps against the city ray, bounce, fuse into the shared blast. |
| Melee weapons | `src/game/combat/melee.js` `weaponMove` | The fist moves scaled by the catalog's damage and reach: no new poses (W1 owns those). |
| Scope zoom | `src/game/camera.js` `zoomedFov` | The aim FOV narrows so a target looks `magnification` times larger; HUD `#scope-overlay` replaces the crosshair for scopes, reflex and holo sights swap the crosshair reticle. |
| Store and workbench | `src/game/economy/` (Latch & Lead) | See section 4. |

## 2. Weapons

| Slot (key) | Weapons |
|---|---|
| Sidearm (1) | Kestrel Service, Pipit Compact, Morrow Heavy (pistols); Vesper Six (revolver) |
| Long gun (2) | Harrier SMG, Brant Pump (shotgun), Tern Compact Carbine, Corvid AR, Osprey Battle Rifle, Rook Scout Rifle (marksman), Heron Longbolt (sniper), Auk Light Support (LMG) |
| Fists (3) | — |
| Melee (4) | Shear Field Knife, Ash Bat, Pry Bar, Steel Pipe; BladeArena's Dagger, Gladius, Short Sword, Arming Sword, Longsword, Saber, Rapier, Falchion |
| Throwable (5) | Pip Fragmentation Grenade |

A slot key cycles the owned weapons of that slot. The mouse wheel or the gamepad switch walks every owned weapon.
B switches fire mode, R reloads, and T while aiming switches the laser or light. A grenade throws on fire while
aiming, with a 0.9 s cooldown; its blast is reported as a gunshot crime (the existing panic and wanted rules apply).

## 3. Attachments

Optics (red dot, holographic, 4× and 8× scopes), muzzle devices (pistol and rifle suppressors, brake, compensator,
shotgun choke), foregrips (vertical, angled), side devices (light, laser, light-laser combo), the extended magazine and
two stocks. Each one changes stats only through the catalog: a suppressor changes the sound recipe (`shot-suppressed`,
`rifle-suppressed`), loudness heard by pedestrians, flash energy and range; scopes set the zoom; grips, brakes and
stocks change recoil and aim time. The held model mounts the part's root at the matching `attach_*` socket, and the
weapon's own muzzle, sight and support-grip sockets move to the part's.

**No compile on attach.** Finishes change colour, metalness and roughness of the shared material roles, and every
attachment and finish variant is drawn in the activation warm-up (`prepareWarm`), so mounting, removing or recolouring
links no new program. A weapon bought or restored after activation loads its GLB and goes through `prepareRoot`
(compile off the frame, sliced upload), as a late car does.

**Constant light count.** HIGH and MEDIUM create one SpotLight for the session at the tier switch; it is lit by
intensity only. LOW and MINIMAL have none (the laser still works; the light does nothing there). Toggling the light
never changes the light count, so it never relinks programs.

## 4. Gun store and workbench

<!-- filled in when lane D lands -->

## 5. Saves

`combat.inventory.capture()` writes `{ version: 2, loadout, ammo, throwables, equipped }` plus the selected weapon,
health, armour and pickups. `prepareRestore` validates everything before it commits; unknown weapons, parts or
finishes are dropped with a warning, malformed data throws. A pre-W2 save (`owned` and `ammo` arrays for Kestrel and
Tern) migrates on load. The checkpoint, quick save (K), quick load (L) and the save slots all use this path.

## 6. Verification

<!-- filled in from the smokes and the bench -->

## 7. Left over

- **Design sources.** The 26 weapon `.blend` files (about 10 MB) are committed in GameSystems `src/weapons/` as the
  brief asked; the asset-storage rule keeps design sources on the Pi's RETRODISK git and only exports plus one example in
  the public repo. Moving them is a one-off decision for the owner.
- **Silhouettes.** Corvid (AR) and Osprey (battle rifle) read alike at game distance; the magazine and handguard
  differ, the outline less so.
- **Hands.** The vertical grip's `attach_grip_support` is a position only, so the support hand keeps the handguard
  hand frame on a vertical grip. Vesper (revolver) and Brant (tube magazine) have no magazine insertion axis, so W1's
  magazine reload is the class default for them, not a cylinder or a shell-by-shell load.
- **Morrow extended magazine** is not fit-checked (the stretch is the generic one).
- **Godot.** `gs_weapon_catalog` carries weapons only; attachments, finishes and throwables need a Godot port of
  `three-models.js` `configure()`.
- **Extended magazines** stretch the stock magazine rather than swapping in a modelled long one.
- **Late programs elsewhere.** The program diagnostic (`scripts/w2-programs-diag.mjs`) saw vehicle materials link
  `oc-scratch-v2` variants on the frame near parked cars (vehicle-damage `scratch-gpu.js`); not a weapons issue, noted
  for the vehicle lane.
