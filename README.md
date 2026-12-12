# OpenCity

OpenCity is an original open-world action game in development. The seeded city supports on-foot combat, ambient pedestrians, traffic, police and four drivable car models (Vireo coupe, Mote hatch, Halden SUV, Tolvan box truck), four quality tiers, and a local driving quick-save slot.
Showcase and documentation site (live viewers, scripted scenes, radio, animals, design docs): [OpenCity-docs](https://github.com/kblood/OpenCity-docs), live at <https://www.dionysus.dk/webxr/OpenCity/docs/>.


## Run and test

Use Node.js 24. The game runs on code vendored from [GameSystems](https://github.com/kblood/GameSystems) and on the MIT
snapshot of [CharacterCreator](https://github.com/kblood/CharacterCreator). Those copies (`src/vendor/`,
`public/vehicle-assets/`, `public/avatar-assets/`) are Git-ignored; the committed `vendor.lock.json` records the exact
commits and the sha256 of every vendored file.

### From a clean clone

```sh
git clone https://github.com/kblood/OpenCity.git && cd OpenCity
npm ci
node tools/fetch-vendor.mjs # Fetch GameSystems and CharacterCreator at the locked commits, sync, verify every hash
npm run dev                 # Start Vite at http://127.0.0.1:5173/ (the sync step accepts the verified copy); `npm run dev:lan` serves the LAN (a headset)
npm test                    # Unit tests
npm run build               # Build dist/
```

`tools/fetch-vendor.mjs` needs only git and access to github.com. It makes a shallow, sparse fetch into `.vendor-cache/`
(Git-ignored), rebuilds the character snapshot with GameSystems' `character-cc/sync_cc.mjs`, and runs
`node tools/sync.mjs --locked`, which fails unless the result matches the lock exactly.

### With the source checkouts (developing GameSystems alongside)

| Environment variable | Default |
|---|---|
| `GAMESYSTEMS_DIR` | `../temp/gs-main` (the GameSystems `main` worktree) if present, otherwise `../GameSystems` |
| `CONTRACTS_DIR` | `../NightfallContractsWebXR-interaction` (must hold its synced CharacterCreator files) |
| `CHROME_PATH` | Auto-detected Chrome or Edge for the browser smoke |

```sh
npm run sync                # Copy GameSystems as committed at main HEAD (git blobs) and rewrite vendor.lock.json
npm run sync -- --worktree  # Copy the live GameSystems files, uncommitted work included (dev and build run this)
npm run sync -- --check     # Verify the vendor copy against vendor.lock.json; reports drift from committed main
npm run test:browser        # Test the build and write test-results/opencity/
```

OpenCity syncs from GameSystems **main only**, and locks only committed, pushed code. To land a change that needs new
GameSystems code:

1. Commit the extension change to GameSystems main and push it.
2. Run `npm run sync` in OpenCity. It reads the files through git as committed at HEAD, so other lanes' uncommitted work
   in the shared gs-main worktree never reaches the copy or the lock.
3. Commit `vendor.lock.json` with the OpenCity change. CI restores exactly that commit from GitHub.

`npm run sync` leaves the lock alone, with a warning, when HEAD is not on `origin/main` yet or `GAMESYSTEMS_DIR` is on
another branch. `npm run dev` and `npm run build` copy the live files (`--worktree`) so you can iterate on uncommitted
GameSystems work; `--check` then lists how that copy differs from the lock.

`npm run sync` mirrors the listed GameSystems extensions into `src/vendor/extensions/`. Each one gets a generated
`SYNCED.json` naming its source commit. Text files are copied with LF line endings, so the locked hashes do not depend on
`core.autocrlf`. The tool checks the game's relative import graph, including transitive imports. It also copies the car
assets from GameSystems and the MIT CharacterCreator snapshot and player outfit from Contracts; it refuses a
CharacterCreator commit after the MIT relicensing. At load, the game checks the vendored vehicle-dynamics and audio
systems (`src/game/vendor-capabilities.js`). If a method the game calls is missing, the game stops with a list of the
missing methods.

## Memory of one game load

`scripts/load-memory-probe.mjs` opens a fresh Chrome, loads the game once at one tier and samples every process in that Chrome's tree every 2 s
(`node scripts/gpu-run.mjs --local -- npx vite build '&&' node scripts/load-memory-probe.mjs --tier=medium`; results in `test-results/load-memory/`).

| Machine | Tier | Peak, all Chrome processes | Peak, the renderer process | Peak, GPU process |
|---|---|---|---|---|
| Mint (Linux, RX 7900 XTX), RSS | MEDIUM | 5.2 GB | 3.9 GB | 0.4 GB |
| Windows (PrivateBytes) | MEDIUM, HIGH | not measured yet: the GPU lock queue and the 5090 queue held the job for hours | | |

One MEDIUM load already costs about 5 GB of the 15 GB on Mint, and its renderer is close to 4 GB. That is a game-side memory problem
(wasm heap and ArrayBuffers), for the L1 and R4 lanes. The renderer is the part that grows: 0.1 GB before the load, 3.0 GB six seconds
in, 3.9 GB at 14 s, flat after that. On Mint the sandbox also caps a renderer's data segment at 8 GB (`RLIMIT_DATA`), so a smoke must
open a new page for each game load (`scripts/lib/fresh-page.mjs`), and a runner's `maxTier` now reaches the smoke as
`OPENCITY_MAX_TIER` so tier sweeps skip tiers above it (`scripts/lib/tier-cap.mjs`). Even then, b3-melee on Mint dropped from 7.3 GB to
2.8 GB available after four loads and tripped the 3000 MB guard: a closed tab does not give all of its memory back at once.

## Smokes that fail on current master

Found by the MINT-QUAL lane; the SMOKE-FIX lane takes them. The first four fail the same way on master on the RTX 5090.
- `b3-melee-smoke.mjs weapons` (firearm switch interrupts swing): `89 !== 100` at the jab check (the jab lands before the switch).
- `c1-missions-smoke.mjs` case `courier-and-slots`: `Waiting failed: 42000ms exceeded`, objective stays `go`.
- `c3-emergency-smoke.mjs`: the paramedic, firefighter, compatibility and (on master) minimal-ambulance/fire cases time out (22 to 45 s waits).
- `opencity-smoke.mjs --scenarios-only`: `TypeError: Cannot read properties of undefined (reading 'x')` in `setup('wall-exit')`, at the first load.
Seen on Mint only, not yet compared with master:
- `c15-water-smoke.mjs`: tier LOW fails "no program linked while the camera visited every site" (programs 209 to 211: fauna-bird, Teeth).
- `opencity-smoke.mjs --camera-only`: timeout in `vehicle-camera-smoke.mjs` line 19 (car speed never above 1.5).
- `opencity-smoke.mjs --vehicles-only`: `Waiting failed: 14000ms exceeded`.
- `opencity-smoke.mjs --combat-only`: every combat check passed, then `Invalid response 200 for /weapon-assets/validation.json` (the file is
  missing from Mint's restored public assets, so the server returned index.html). It passed on the 5090.
  Cause: the farm runner's hand-kept list of synced folders lacked `public/weapon-assets`, so `git clean` deleted it on every
  job and the restore never noticed. The runner now reads the folders from `vendor.lock.json` (`tools/vendor-dirs.mjs`), and
  `vite build` fails when a synced file the lock lists is missing.

## Controls

Press Esc for the pause map. Click to set a waypoint, drag to pan, and scroll to zoom. The minimap shows the GPS route. High and Medium also draw it on the road. Use Settings for quality, sound, camera and HUD preferences, and Controls to rebind keys.

Press **V** or choose **Crash replay** in the pause menu to watch the last 20 seconds on Low, Medium or High. Scrub or play at 0.25×, 0.5× or 1×. Drag to orbit and scroll to zoom, or switch to chase or free camera.

Press **Z** or choose **Photo mode** to freeze the scene. Drag to look, use **WASD** to move, **Q** and **E** to descend and rise, and **Shift** to move faster. Set field of view, roll and exposure, or enable depth of field on High and Medium. **Save PNG** downloads the scene without the interface.

With a standard gamepad, use the left stick to move or steer and the right stick to look. On foot, LT blocks with fists or aims with a firearm, and RT punches or fires. In a car, LT brakes and RT accelerates. A jumps or handbrakes, X enters or exits, Y reloads, LB switches weapons and RB operates vehicle panels. Menu opens the pause screen. Use the D-pad to focus options, A to select, and B to go back.

- Aim a firearm at a civilian with right mouse, or press **U** within reach, to demand their wallet. A recent punch prioritizes that civilian for an unarmed demand. Walk over cash to collect it.
- Aim at the Wren Corner Market clerk to start a holdup. Keep aiming for the full bag or press **U** to rush.
- Press **J** at a Quay Credit ATM to move money between cash and bank. Walk up to the Wren Corner Market counter for first aid or a vest, or the Latch & Lead counter for weapons and ammunition.
- Stop inside Slant Motor Works and press **J** to repair the car or choose a new paint colour outside police sight. **U** still buys the garage's quick respray.
- Use **J** at the Wren Flat sales desk to buy a car. Alternatively, stop inside the Wren Flat bay and press **J** from the driver's seat to claim a car. Park your car in the bay and get out. Return to the desk to sell it with an empty trunk.
- Cash, bank balance, shop purchases and your car save with **K** / **L** and Wren Flat slots.

| Input | Action |
|---|---|
| Click the button or city view | Capture the mouse |
| Mouse | Orbit the camera on foot or in a car. The seated view recenters after a short pause. |
| W, A, S, D | Move relative to the camera |
| Shift | Sprint |
| Space | Jump |
| Left mouse with fists | Punch. Follow-up presses chain jab, cross, and hook. |
| Hold right mouse with fists / . (period) | Block and soft-lock / switch targets while blocking |
| N / , (comma) | Kick / sidestep (hold A or D to choose the side) |
| I with a firearm / C with fists | Pistol-whip / takedown on a downed opponent |
| Hold right mouse, then left mouse with a firearm | Aim over the shoulder and fire |
| 1 / 2 / 3 or mouse wheel | Select Kestrel, Tern after purchase, or fists (the starting slot) |
| R on foot | Reload |
| B | Switch the Tern between semi and auto |
| F | Enter a nearby car (driver seat), or exit when stopped. At an occupied car, F at any occupied door drags that occupant out (the others climb out and run); from the front passenger door you slide to the wheel, from a rear door you stay outside. |
| Hold F while driving | Bail out of a moving car (about 0.4 s). Landing above jogging pace hurts. A short tap at speed only shows the hint. |
| Shift+F | Enter a nearby car's passenger seat |
| E | Open or close the nearest door, hood or trunk |
| X / T | With the trunk open: store / take reserve ammo |
| G | Right a flipped car |
| W or ↑ while driving | Accelerate (brakes first while rolling backwards) |
| S or ↓ while driving | Brake; keep holding below ~1 m/s (3.6 km/h) to reverse |
| A/D or ←/→ while driving | Steer |
| R while driving | Same as S (brake, then reverse) |
| Space while driving | Handbrake |
| Hold C while seated | Look back, then return to the previous view on release |
| , (comma) / . (period) while driving | Previous / next radio station (the last step turns the radio off). Each car remembers its station. |
| K / L | Quick-save / quick-load this city seed |
| O | Open contacts, save to the active slot, or open the map |
| J | Start or retry a mission, use shops and ATMs, or interact at Wren Flat |
| Esc | Release the mouse |
| Q | Cycle HIGH → MEDIUM → LOW → MINIMAL |

Open the phone with **O** to call Iona Vale, Neri Moss, Mara Silt, or courier dispatcher Pax Reed.
Amber coronas also start jobs. Follow the objective marker and GPS. Press **J** after a mission failure
to restore its latest objective checkpoint. Mission payouts and completion are autosaved in the active slot.
At **Wren Flat** northwest of the plaza, the blue ring opens three numbered save slots and
the violet ring advances the city clock by six hours.

- **Shift+J** starts or ends a taxi shift from the driver's seat of a car with a free front passenger seat. Follow the taxi marker, stop by the hailer, and wait for them to get in. Stop again at the destination. Fast, clean trips earn a tip, and consecutive fares earn a streak bonus.
- Press **J** on foot at **Quay Medical (+)** or **Slate Fire & Rescue (F)** to request a service vehicle. Enter its driver seat and press **Shift+J** to start or end the shift. For paramedic work, stop near the patient, wait for loading, and stop at the hospital drop-off **(H)**. For firefighter work, stop within hose range of the burning car before it spreads. Completed levels pay cash and start another call. The pause menu's **Stats** tab tracks both services.
- **J** enters **Survey Mile** or **Foundry Dash** from the driver's seat at the blue race grid. Line up facing the course and wait for the countdown. Pass each checkpoint in order. **J** leaves the race, and you can return to the grid to try again.
- Approach the orange stunt ramps straight at **40 km/h or more** and land upright beyond the ramp. Walk over violet atlas tabs in the alleys to collect them. The minimap shows nearby tabs.
- The pause menu's **Stats** tab tracks travel, thefts, jumps, wins, fares, earnings and atlas tabs. **K** / **L** and Wren Flat slots save that progress.

Use `?quality=high|medium|low|minimal` to choose a starting tier. MEDIUM is the default. `?seed=1704` selects the default city seed. The FPS readout counts game renders and drops to zero when LOW or MINIMAL sleeps. `?debug=1` exposes the controller and frame counters used by the smoke.

Walk over gold ammo packs to replenish your reserves. The nearest hospital restores health and armor after death.

See the [phase plan](docs/PLAN.md), [P0 implementation notes](docs/P0_NOTES.md), [P2 driving notes](docs/P2_NOTES.md), and [P3 combat notes](docs/P3_NOTES.md), [P5 vehicle notes](docs/P5_NOTES.md), [test scenarios](docs/TEST_SCENARIOS.md) for measurements and integration contracts.
