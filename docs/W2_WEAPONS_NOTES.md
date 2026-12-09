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
| Fists, melee, grenades (3) | Fists; then Shear Field Knife, Ash Bat, Pry Bar, Steel Pipe and BladeArena's Dagger, Gladius, Short Sword, Arming Sword, Longsword, Saber, Rapier, Falchion; then the Pip Fragmentation Grenade |

A slot key cycles the owned weapons of that slot. 3 puts the gun away, and pressing it again walks the melee weapons,
then the grenades. Keys 4 to 6 belong to V2 (greet, compliment, insult). The mouse wheel or the gamepad switch walks
every owned weapon.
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

Latch & Lead, the armory counter, opened with the shop key (J). Rules, prices and the workbench in detail:
[W2_STORE_NOTES.md](W2_STORE_NOTES.md).

- **Sells through `src/game/economy`.** Six tabs: Sidearms, Long guns, Melee, Throwables, Ammo and Workbench. Weapon rows
  come from the catalog and `WEAPON_PRICES`; a firearm comes with a loaded magazine. Ammo is one catalog box per purchase,
  or the rounds that still fit, priced pro rata. Grenades sell one at a time up to the carry cap of 6. The money goes
  through the wallet and the shop receipt, like C8's counters.
- **Workbench.** A picker over the owned firearms, then:
  - an orbit preview on its own small `WebGLRenderer`, created when the tab opens and disposed when it closes, while the
    game is paused, so no compile happens during play;
  - stat bars with green and red deltas while a part is hovered or focused;
  - buy, mount and remove per slot;
  - finishes.
- **Gating.** The counter is closed while the player is wanted, and outside 09:00–21:00 game time (the day-cycle clock). It
  closes mid-dialog when 21:00 passes.
- **Saved** through the existing checkpoint, K and L: parts, mounts and finishes are part of `combat.inventory.capture()`
  (section 5). Nothing new is needed.
- **Store UI evidence:** `docs/evidence/w2/w2-store-*.jpg` (tabs, workbench before / hover / after, scoped view, closed at
  night, closed while wanted). The real-input smoke is `scripts/w2-store-smoke.mjs`.

## 5. Saves

`combat.inventory.capture()` writes `{ version: 2, loadout, ammo, throwables, equipped }` plus the selected weapon,
health, armour and pickups. `prepareRestore` validates everything before it commits; unknown weapons, parts or
finishes are dropped with a warning, malformed data throws. A pre-W2 save (`owned` and `ammo` arrays for Kestrel and
Tern) migrates on load. The checkpoint, quick save (K), quick load (L) and the save slots all use this path.

## 6. Verification

**Player smoke** (`OPENCITY_SMOKE_GPU=1 node scripts/w2-weapons-smoke.mjs`; report in
`test-results/w2-weapons/report.json`). It passed on the RTX 3080 Ti under the shared build lock, and again on the branch
merged with master (d42df23) on the farm's RTX 5090 (job `jmxayj8u8312f`, 0 errors); the evidence images are from that run.
On the final branch (70deddd, merged with master's B9-1, T1 and C13) the weapons, store (`scripts/w2-store-smoke.mjs`) and
B9 buildings smokes pass together on the 5090 (job `jmxb7f3kk7830`, 0 errors each), and C8's shops smoke passes (job
`jmxb7d6jree20`). Weapons and parts are granted as setup (the store smoke buys them);
everything the player does is real keys and mouse:

- all 25 catalog weapons load their GLB and are selected with the slot keys (1, 2, 3) and photographed held from a
  fixed camera (MEDIUM, 13:30, clear): firearms come out through W1's weapon-pose layer, upright, both hands on;
- Tern before and after mounting the 4× scope, rifle suppressor, vertical grip and light plus a finish: the weapon's
  meshes draw with programs that all existed before the mount (no link; checked per mesh with `?trace=1`);
- Kestrel fires loud, then suppressed after `supp-pistol` (`combat:shot.suppressed`); the laser switches on and off
  with T while aiming;
- the Tern's 4× scope narrows the aim FOV from 46.0° to 12.11° (the 4× field), shows the overlay and hides the
  crosshair; the suppressed shot fires; the weapon light lights with the scene's light count unchanged;
- a Pip grenade thrown with the mouse (count 3 → 2) detonates up the street with the player unhurt; the bat swings;
- K saves, unmounting the scope and suppressor changes the build, L restores the parts and the finish;
- on HIGH, MEDIUM, LOW and MINIMAL: a scoped Tern shot and a Corvid chase-camera shot; the weapon light exists only on
  HIGH and MEDIUM; no page errors.

Evidence (`docs/evidence/w2/`): `ingame_held_contact-sheet.jpg` (every weapon held),
`ingame_attach_tern_before-after.jpg`, `ingame_scope-tern.jpg`, `ingame_laser-kestrel.jpg`, `ingame_light-tern.jpg`,
`ingame_grenade-flight.jpg`, `ingame_bat-swing.jpg`, `ingame_chase-corvid_tiers.jpg`; the library renders
(`look-target_*.jpg`, `fit_*.jpg`, `library_contact-sheet.jpg`) from GameSystems.

**Frame time.** `scripts/opencity-gpu-bench.mjs --uncapped --existing-dist`, walk and firefight on HIGH and MEDIUM,
2 s warm-up and 10 s capture, ANGLE D3D11.
- **Where:** the R3 farm's RTX 5090, all four runs on one machine, in the order master, W2, W2, master (farm jobs
  `jmxaoa1a22284`, `jmxaonmfg345e`, `jmxap1a1wf515`, `jmxapkcus0a02`).
- **Control:** master `1a3a411`, vendor at its locked GameSystems `2f8584b`.
- **Candidate:** the merged W2 branch, vendor at GameSystems `4095c2d`.
- **Reports:** `docs/evidence/w2/bench/`.

Each cell is the two runs of each build, control → W2:

| Tier | Scenario | Renders / s | Frame p95 ms | GPU p95 ms | Draws p50 |
|---|---|---:|---:|---:|---:|
| HIGH | walk | 389, 393 → 393, 393 | 3.4, 3.3 → 3.4, 3.4 | 1.86, 1.83 → 1.85, 1.84 | 208, 226 → 211, 211 |
| HIGH | firefight | 358, 365 → 346, 349 | 3.7, 3.6 → 3.8, 3.7 | 1.46, 1.42 → 1.54, 1.54 | 216, 216 → 244, 233 |
| MEDIUM | walk | 684, 657 → 672, 661 | 2.0, 2.1 → 2.0, 2.1 | 0.93, 1.03 → 0.96, 0.96 | 129, 135 → 135, 135 |
| MEDIUM | firefight | 407, 401 → 388, 390 | 3.1, 3.2 → 3.2, 3.2 | 1.19, 1.21 → 1.31, 1.27 | 229, 233 → 246, 245 |

- **Walking costs nothing.** The weapon is holstered there.
- **In the firefight the held rifle costs about 0.1 ms.** Frame and GPU p95 each rise by about 0.1 ms and renders per
  second fall by about 4 %. The rifle is now the modelled GLB, not W1's box stand-in: the Tern alone has
  17 primitives, plus its shadow draws on HIGH. That accounts for the 12 to 28 extra draws.
- **Programs.** No program links when a weapon is drawn or a part is mounted (the smoke checks this).

On this PC's RTX 3080 Ti the same alternating pair could not be measured. Other lanes held CPU load between 35 and
96 %, and frame p50 swung from 10 to 29 ms within one build. The farm numbers replace those runs.

## 7. Left over

- **Design sources.** The 26 weapon `.blend` files (about 10 MB) are committed in GameSystems `src/weapons/` as the
  brief asked; the asset-storage rule keeps design sources on the Pi's RETRODISK git and only exports plus one example in
  the public repo. Moving them is a one-off decision for the owner.
- **Silhouettes.** Corvid (AR) and Osprey (battle rifle) read alike at game distance; the magazine and handguard
  differ, the outline less so.
- **Hands.** The vertical grip's `attach_grip_support` is a position only, so the support hand keeps the handguard
  hand frame on a vertical grip. Vesper (revolver) and Brant (tube magazine) have no magazine insertion axis, so W1's
  magazine reload is the class default for them, not a cylinder or a shell-by-shell load.
- **Draw calls of a held weapon.** A firearm GLB draws one primitive per material per node: the Tern draws 17, the
  Corvid and Osprey 21. Merging the static nodes per material at template load would cut this to about 6 to 8 per
  weapon. This is the A7 vehicle approach. The magazine, the stock and the folding sight stay separate, because
  they stretch or hide. The merge belongs in GameSystems `three-models.js`. It is the fix for the 0.1 ms firefight
  cost in section 6.
- **Grenade grip.** A held grenade sits in the palm (60 % of the way from the wrist to the middle knuckle), but the
  hand stays open. W1 has no closed throwable grip yet.
- **Morrow extended magazine** is not fit-checked (the stretch is the generic one).
- **Godot.** `gs_weapon_catalog` carries weapons only; attachments, finishes and throwables need a Godot port of
  `three-models.js` `configure()`.
- **Extended magazines** stretch the stock magazine rather than swapping in a modelled long one.
- **Heron's factory scope** (fixed). Removing it did not survive a save and load. GameSystems `523a4a7` saves a removed
  default part as `slot: null`, and master's vendor lock now carries `weapons` at that commit.
- **Parked trunks** (fixed, not a weapons change). T2's idle path for parked cars skipped the vehicle core step, which is
  what moves panels, so a trunk opened on a resting car never moved. C8's shops smoke timed out at its trunk step, and a
  player could not open a parked car's trunk either. GameSystems `2238387` keeps a car awake while a panel travels; the
  lock moves only `vehicle` and `vehicle-dynamics` to it.
- **Garage prompt mid get-in** (fixed). A shop dialog pauses the game, so pressing J during B11's animated get-in froze
  the player at the door, and 'Park and get out' then failed. `vehicles.canService()` now also requires the driver to be
  seated; B9-1's garage prompt uses the same check. The C8 smoke also needed waits for B11's animated get-out and P1's
  new respray prompt; master's own run of it had stopped at the armory since W2 changed the slot keys. It passes again
  on the farm's RTX 5090 (job `jmxb7d6jree20`, 6 checks, 0 errors).
- **Other smokes on old text.** `b7-police-smoke` still waits for the prompt 'Repair / Respray', which P1 renamed to
  'Repair or respray'; it belongs to the police lane.
- **Late programs elsewhere.** The program diagnostic (`scripts/w2-programs-diag.mjs`) saw vehicle materials link
  `oc-scratch-v2` variants on the frame near parked cars (vehicle-damage `scratch-gpu.js`); not a weapons issue, noted
  for the vehicle lane.
