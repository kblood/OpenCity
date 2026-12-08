# W2 gun store and workbench (Latch & Lead)

Opened at the armory counter with the shop key (J by default), as in C8 ([C8_SHOPS_NOTES.md](C8_SHOPS_NOTES.md)).

## Rules

- **Closed** while the player has wanted stars, and outside **09:00–21:00 game time** (`timeWeather.hour`, the same clock the
  day cycle uses). The closed message names the opening hour. The clock is checked on every command, so the counter closes
  mid-dialog if 21:00 passes. Pure rules and price math: `src/game/economy/store-logic.js` (tests: `tests/store.test.js`).
- **Tabs**: Sidearms, Long guns, Melee, Throwables, Ammo, Workbench. Left and right arrow keys, Home and End move between
  them; Escape leaves. Weapon rows come from the catalog (`weaponsForTab`), priced by `WEAPON_PRICES`. A firearm includes a
  loaded magazine.
- **Ammo** is one catalog box per purchase (`arsenal.ammoBox`) for each owned firearm. When fewer rounds than a box still fit
  (`arsenal.room`), the button sells the remaining rounds pro rata (rounded up); with no room it is disabled.
- **Grenades** are sold one at a time up to the carry cap of 6. The first costs the weapon's store price (it unlocks the
  item), later ones one catalog box divided by the box size.
- C8 command ids are kept: `kestrel`, `tern`, `kestrel-ammo`, `tern-ammo`. They now sit under the Sidearms, Long guns and
  Ammo tabs, so `scripts/c8-shops-smoke.mjs` clicks the tab first, and the pistol box is 30 rounds for $30, then a $15 top-up.
  Other command ids: `tab-<id>`, `bench-<weapon>`, `bench-fit`, `part-<part>`, `finish-<finish>`.

## Workbench (`workbench.js`, `workbench-preview.js`)

- Owned firearms only. A weapon picker, then an orbit preview, stat bars with deltas, one list per slot (optic, muzzle,
  underbarrel, side rail, magazine, stock) and the finish list.
- A part button reads `$price`, `Mount` (owned) or `Remove` (mounted). Buying calls `addPart` then `mount`; the money goes
  through the shop's receipt. Hovering or keyboard-focusing a part shows `arsenal.preview` with that part swapped in
  (`If fitted: …` or `If removed: …`); leaving restores `Current build`. Deltas are whole points: green `+n`, red `−n`.
- The preview owns a small `WebGLRenderer`, created when the Workbench tab shows and disposed when it hides or the shop
  closes (the game is paused, so shader compiles there never touch play). Key, fill and back lights ride on the camera over
  a neutral background and a room environment. Drag orbits, the wheel zooms, arrow keys rotate, `+`/`-` zoom, Home or
  **Reset view** refits. The weapon is fitted to its bounds on open and when the weapon changes.
- Saving needs nothing new: parts, mounts and finishes live in `arsenal.capture()` (the checkpoint, K and L).

## Known gaps

- Removing the Heron's factory scope came back after a save and load: GameSystems `loadout.serialize()` did not record an
  unmounted default part. GameSystems `523a4a7` fixes this (`slot: null`), and the fix arrives with the next vendor sync.
  No other weapon has a default part.
- The held weapon is re-dressed by the arsenal's `changed` callback; the preview loads its own GLBs (the browser cache
  serves them) rather than sharing the game's instances.

## Evidence

`scripts/w2-store-smoke.mjs` (real keys and mouse; fixtures only teleport, grant cash and set the clock and wanted stars):
screenshots in `test-results/w2-store/`, key ones copied to `docs/evidence/w2/w2-store-*.jpg`.
