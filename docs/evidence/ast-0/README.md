# AST-0: the Aster Sedan is gone

The Aster Sedan was taken out of everything a player can meet. `DEFAULT_MODEL` is now `mote_hatch`. Four cars remain: Mote hatch,
Vireo coupe, Halden SUV and Tolvan box truck.

## What changed

- Traffic, parked cars, garages and property, missions, scenarios, scanner lines, spawn defaults and the controls text no longer use it.
  Kerb car ids keep the internal prefix `aster-N` (renaming would break saves; players never see it).
- Traffic mix (share of cars): Mote 48, Vireo 28, Halden 17, Tolvan 7. Parked cars: Mote 48, Vireo 24, Halden 21, Tolvan 7.
  Districts: suburbs Mote 52 / Vireo 20 / Halden 24 / Tolvan 4; docks Tolvan 56 / Halden 22 / Mote 14 / Vireo 8; industrial Tolvan 38 /
  Halden 27 / Mote 22 / Vireo 13; park Mote 55 / Vireo 33 / Halden 12; highway Vireo 30 / Halden 21 / Tolvan 23 / Mote 26.
- Build: the Aster GLBs, the Aster rig rules in `tools/vehicle-rig` and its `vendor.lock.json` entries are gone. The two Aster GLBs I could
  measure were 5.6 MB and 2.4 MB (about 8.0 MB); any `_lod1`/`_lod2` Aster files the current build produced are not counted. The scanner
  audio bank also shrank by 24,390 bytes (585,192 to 560,802). The vendored GameSystems example files are untouched.

## Old saves

A save, checkpoint or garage record that holds `aster_sedan` (or a pre-model-naming vehicle record with no model id) loads as the Mote
(`src/game/vehicles/legacy-models.js`, `catalog.js` alias, `checkpoint.js`). Kept: position, heading, running state, lights, locks, panel
openness (`trunk` becomes `hatch`), damage, tyres, motion, and fuel and battery as the same fraction of the new capacity. Not kept: cargo.
A rear-seat occupant is moved to the Mote's front door slot, and rear-door animations are dropped. `tests/retired-models.test.js` loads real
Aster records captured before the removal (`tests/fixtures/retired-aster-sedan.json`).

## Seats and glass, every remaining model

Looked at from outside, close up, from four angles (rear from above, side through the door glass, front three-quarter, rear window), on all
four tiers by day (`lineup-HIGH-day.jpg`, `lineup-MINIMAL-day.jpg` here; MEDIUM and LOW and the night sheets were rendered too) and on HIGH, MEDIUM,
LOW and MINIMAL at night (night sheets are very dark: the test hooks have no headlight switch, so a night shape is all they show).

| Model | Result |
| --- | --- |
| Vireo coupe | Clean. Seats and headrests read through the glass as a normal cabin; nothing pokes out of the body or the rear window. |
| Mote hatch | Clean. Same. The old Aster complaint (seats through the rear window) does not repeat. |
| Halden SUV | Clean. Same, including the rear hatch glass close-up. |
| Tolvan box truck | The cargo box, roll-up door and rear are clean. The cab glass and cab seats were not seen clearly (the front three-quarter view is blocked by a wall in the yard), so I am not claiming a verdict on the cab. |

No geometry problem found, so there is nothing to report to the car geometry owner.

## Verified as the player

Real keys: F to enter, W to drive, chase camera. Parked cars and street traffic from a still camera, then the player's own car.

- Legacy world: HIGH, MEDIUM, LOW, MINIMAL.
- Real world: HIGH, MEDIUM, LOW. Real world MINIMAL: `l1` passes on re-run (lane and master with the Mote); see the follow-up below.
- Across those runs the model census saw Mote 1093, Vireo 759, Halden 297, Tolvan 126 and the player's Mote; nothing named Aster.

Shots in this folder: `real-high-chase.jpg`, `legacy-medium-chase.jpg`, `real-medium-chase.jpg`, `legacy-minimal-chase.jpg`,
`legacy-high-parked-halden_suv.jpg`, `real-low-traffic-vireo_coupe.jpg`, `real-minimal-parked-vireo_coupe.jpg`, `real-minimal-chase.jpg` (see below) and the two lineup sheets.

## Test results

- `node --test --test-concurrency=3`: 616 pass, 0 fail (with the new retired-model tests).
- lint, syntax, vendor, assets: pass.
- `npm run gate` in both worlds (`gate-smoke --world=both`): 8 of 8 checks pass in legacy and in real.
- `l1-player-car-smoke`: pass on HIGH, MEDIUM, LOW, MINIMAL.
- `t2-parked-smoke`: pass on HIGH, MEDIUM, LOW, MINIMAL.
- `b1-car-entry-smoke`: see below.

### b1 failures that also fail on master

Run against origin/master `0ee1895d` (which still has the Aster) the same b1 cases fail the same way, so they are not from this change:

- "carjack pulls a rolling driver out" times out waiting for the carjack transfer, on every tier, on master and on this lane.
- "tolvan_box driver entry and exit" times out on MEDIUM and LOW (passes on HIGH) on master; flaky, unrelated to the Aster.
- A tier start (`start()` after a page reload) sometimes times out at 40 s on LOW/MINIMAL, on master too.

One b1 case did need a change: "mote_hatch carjack from the front-passenger door" waited for two other occupants to land, which was true for
the four-seat-fixture Aster but not for the two-seat Mote (the pulled passenger is not one of the "others", so only the driver lands). It now
expects one for the Mote and two for the Halden. With that change it passes on MEDIUM and HIGH.

## Follow-up (not this lane): real world, MINIMAL, frozen clock never boots

Loading `?world=real&quality=MINIMAL` with `hour=14&daySeconds=1e15&tips=off` stalls after about 20 frames with FPS 0 and never enables the
capture button (240 s timeout). It does the same on origin/master (`scripts/boot-probe.mjs`, 5090 runner), and it boots in 35 to 45 s
with the same URL without those three parameters. No console errors; the only console line is `[buildings] sign atlas full: 41 px/m, 0 faces left out`.
The last boot stage reached is the running game with the HUD and "Physics engine Cannon / Jolt" showing. MEM-1 hit the same timeout.
`scripts/ast0-shots.mjs --free-clock` drops those parameters for the real MINIMAL shots.

## Follow-up (not this lane): real world, MINIMAL, player car intermittently not drawn

`l1 --world=real --tiers=MINIMAL` failed once on the merged lane ("the driven car has a model (lod undefined)"), and `real-minimal-chase.jpg`
was taken in that state: the driver is shown with no car under. Reruns on this PC (local RTX 3080 Ti) passed on both sides: the lane at
`8098adce` (`PASS MINIMAL: 68.4 km/h, lod 0`) and master parent `051c7bdd` with the Mote forced (`PASS MINIMAL: 67.8 km/h, lod 0`). The
lane's code diff against that master parent touches no drawing path (the only `visuals.js` change drops the Aster-only far-wheel option),
so this is an intermittent real-world MINIMAL boot or model-load race, not an Aster removal effect. Not root-caused; `real-minimal-parked-vireo_coupe.jpg` shows traffic cars draw normally at that tier.

## Re-running

`node scripts/gpu-run.mjs --lane=ast0 -- npx vite build '&&' node scripts/ast0-shots.mjs --mode=lineup|player --out=test-results/ast0`
