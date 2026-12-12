# CAR-LUX build: Linden luxury saloon, direction B

The Linden (`linden_saloon`, platform `p2_luxury`) is OpenCity's luxury car: a long-wheelbase four-door saloon for the rich
districts and the crime bosses. It is an original design and resembles no real car or brand. The owner chose **direction B**
(contemporary) at the [look gate](../look/README.md). This stage builds it in full, fixes the look-gate review points, exports
LOD0-2 and puts the car in the game: traffic, parking, sound, damage and the car actions.

Look first at [`renders/linden_front34.jpg`](renders/linden_front34.jpg) and [`renders/linden_rear34.jpg`](renders/linden_rear34.jpg),
then at the in-game shots in [`shots/`](shots/).

## Where it lives
- **GameSystems** (branch `car/lux`, merged to `main`):
  - design seed `vehicles/linden_saloon/seed.py`;
  - runtime export `export/vehicles/linden_saloon{,_lod1,_lod2}.glb` with the `vehicle`, `seats` and `anchors` sidecars;
  - generic carkit changes in `scripts/carkit/` (listed below), used by every carkit car.
- **Design source:** `design.blend` is versioned on the asset remote (GameSystems `docs/ASSET_SOURCES.md`), not in the public
  repo. The public repo keeps the seed and the exports.
- **Licence:** the model, its seed and its sidecars are new work for this lane, **CC0-1.0**. No external model, texture or font.
- **OpenCity** (this branch): catalog, traffic, parking, sound, damage rig, car actions, smokes and the vendor lock.

## The car
| | |
|---|---|
| Length / width over mirrors / height | 5.427 m / 2.153 m / 1.487 m (body 1.99 m wide over the arches) |
| Wheelbase / track | 3.20 m / 1.66 m |
| Tyres | 255/45 R20 on a silver-painted fifteen-spoke rim |
| Mass | 2250 kg, centre of mass 0.52 m up |
| Engine | petrol, 700 Nm from 2000 to 4300 rpm, idle 650 rpm, eight speeds (4.70 ... 0.67, final drive 2.82) |
| Chassis | soft springs (42 kN/m), firm damping (6.2 kNs/m), drag 0.28 |
| Doors | four hinged doors, bonnet, boot lid and fuel flap, all animated (`Open_Door_FL/FR/RL/RR`, `Open_Hood`, `Open_Trunk`, `Open_FuelFlap`) |
| Seats | driver, front passenger, two rear seats; each door has its own seat |
| Boot | 296 L |

**Design, direction B:**
- **Glasshouse:** four-light, with a long soft C pillar that sweeps into a short deck.
- **Face:** a low, wide grille of horizontal polished blades in a plain polished frame. Slim headlamps that wrap round the corner.
- **Tail:** slim tail lamps joined by a full-width light bar across the boot lid.
- **Trim:** one shoulder line from lamp to lamp, a high belt, a polished DLO surround, a polished sill strip and polished handles.

## Look-gate fixes
The owner's five review points, then the defects this stage found on the way.

| Review point | Fix | See |
|---|---|---|
| **Front corners:** a plain painted area next to the small lamps | The headlamps run on round the corner and back along the wing under the shoulder crease, to a point 46 cm behind the nose; the DRL, the polished tier and the amber indicator follow. Below them, a polished-ring lower slot fills the corner. The corner inlets wrap further and the bumper split moves behind the lamp tip. | [`headlamp`](renders/linden_headlamp.jpg), [`nose`](renders/linden_nose.jpg) |
| **Uneven highlight on the bonnet near the cowl** | The centre line holds its slope to the bonnet's rear edge and turns up into the screen inside the cowl. The creases run the full depth to the shut line and die in the cowl. The crease ledge now ramps in over 30 cm instead of 12 cm: the short ramp left a trough that made the highlight zig-zag. | [`zebra_front34`](renders/linden_zebra_front34.jpg), [`zebra_hi34`](renders/linden_zebra_hi34.jpg) |
| **Mirrors 2.27 m across** | 2.153 m. | [`front34`](renders/linden_front34.jpg) |
| **A more formal multi-spoke wheel** | A fifteen-spoke rim of fine straight spokes (carkit wheel style `multi`). | [`side`](renders/linden_side.jpg) |
| **The soft lower tail** | The tail face stays upright to 32 cm and turns under on a 9 cm radius, with squarer lower corners in plan and a crisp 8 mm lip across the tail over the reflectors. | [`tail`](renders/linden_tail.jpg), [`rear34`](renders/linden_rear34.jpg) |

Found and fixed in this stage:
1. **A torn white patch on the tail-lamp lens.** The crowned lens took its shading normals from the vertices it shares with the
   lamp's flange, and the per-vertex fit scattered. The lens normals now ignore the flange and the tilt is smoothed over 2.5 cm
   (`scripts/carkit/lamps.py`, `crown_lens`). [`taillamp`](renders/linden_taillamp.jpg).
2. **A stub bar like an emblem at the top of the grille.** The outline clip left a short bar on the margin line. Bars shorter
   than half the longest are now dropped (`grille_mesh`). The grille is horizontal blades only. [`nose`](renders/linden_nose.jpg).
3. **Glass read milky** at the look gate: the full build has the cabin, so the glass now shows seats and trim.

## Trade-dress check
Strict, as asked: neither the grille nor the lamps may read as a real luxury brand.

- **No badge, mascot, logo or brand name** anywhere: not on the grille, the bonnet, the boot lid, the wheels or the plates
  (the plates are blank).
- **Grille:** a low, wide rectangle with rounded corners in a plain polished frame, filled with eight horizontal polished blades.
  There are no vertical bars or vanes, no centre bar or emblem, no bell or temple outline, and no outline that kinks into a
  shape (no kidney pair, no hourglass, no shield, no hexagon, no spindle). The grille stands apart from the lamps, with painted
  body between them. Horizontal blades in a plain frame are generic across makes and decades.
- **Headlamps:** a slim tapering unit with a light-guide DRL along its top edge, an amber indicator blade along its lower
  edge, two round projector lenses and one plain reflector bowl. At night the two lenses and the bowl light; the DRL stays on.
  No split-level lamp, no ring or halo round the projectors, no signature shape (no hockey stick, no hammer, no crystal
  pattern, no "eye" with a pupil).
- **Tail:** a slim full-width light bar joining two slim wrap-round tail lamps. Full-width bars are common to many current
  makes; the Linden's is a plain constant-height strip with no lettering or logo in it.
- **Wheels:** fifteen plain straight spokes, a plain centre cap with no logo.

## Export
`scripts/carkit_build.py --vehicle linden_saloon --reseed --stage full --export --lods 0,1,2` at GameSystems `4dc4f15`.

| level | triangles | budget | materials | file |
|---|---|---|---|---|
| LOD0 | 99,205 | 100,000 | 33 | 5.65 MB |
| LOD1 | 44,519 | 45,000 | 32 | 2.38 MB |
| LOD2 | 7,883 | 8,000 | 21 | 0.58 MB |

- **Engine-neutral:** glTF 2.0 binary, metres, Y up, the car faces +Z; no textures, no custom shader and no required
  extension (only the optional `KHR_materials_clearcoat` and `KHR_materials_specular`, which an importer may ignore). Every surface uses a standard carkit material slot by name (`Paint`, `Chrome_Bright`,
  `Glass_Laminated_Smoke`, `Lamp_LED_*`, `Lamp_Lens_*`, `Interior_*`, `Rubber_Tire`, `Metal_WheelAlloy` and so on), so M1-E's
  runtime finishes, or the Unity client's, bind to the slots. The slot colours in the GLB are only fallbacks.
- **Nodes:** each door, the bonnet, the boot lid and the fuel flap is its own node with its own pivot; every pane of glass and every
  lamp is its own node, which the damage rig breaks one by one.
- **Sidecars:** `vehicle.json` (dimensions, parts, pivots, cargo, fuel, dynamics), `seats.json` and `anchors.json`.
  `tools/derive_anchors.mjs --check` passes.

## No clipping
`scripts/carkit_clipcheck.py --vehicle linden_saloon --quality lod0 --cabin-ref 0,.1,.75` builds the closed body and tests every
cabin, engine-bay and boot part against the shell: **PASS, 0 objects clip, 0 touch** (161,720 shell triangles, 45 inner objects).

The same check on the carkit's P1 sample sedan (`p1_sedan`, not shipped in OpenCity) fails, as it already did before this lane:
its B pillar trims show through the shell by up to 40.6 mm, its sill treads by 35.6 mm and its boot tub by 39.3 mm. This lane's
carkit changes leave P1's interior unchanged; the fix belongs to whoever next works on P1.

## In the game
- **Catalog:** `Linden Saloon` (`src/game/vehicles/catalog.js`), with its seats and anchors.
- **Traffic share** (weight out of each table's total):

  | district | Linden | of |
  |---|---|---|
  | downtown (Ledger Heights) | 12 | 100 |
  | park (Mallowmere Park) | 10 | 100 |
  | highway | 6 | 106 |
  | default | 5 | 100 |
  | suburbs | 4 | 104 |
  | docks | 2 | 102 |
  | industrial | 0 | 100 |

- **Parking:** 8 in 104 of the parked cars city-wide (`PARKING_WEIGHTS`), and Mallowmere Park's district kerb car is a Linden.
- **Driving profile** (AI traffic): heavy and smooth. Soft acceleration (1.5 m/s²) and braking (2.7 m/s²), a 1.35 s time gap,
  polite lane changes, 4 % under the pace, and a 3.1 m look-ahead for the long wheelbase.
- **Quiet:** its engine plays at 0.55 of the default car's loudness, for the player's car and for traffic (`engineGain`).
- **Damage:** a damage rig with four doors, the boot lid, every pane and every lamp including the four indicators
  (`src/game/vehicles/damage-rigs.js`).
- **Car actions:** doors, bonnet, boot and fuel flap from the anchors sidecar (`src/game/vehicles/car-actions.js`).
- **Tools:** `tools/vehicle-rig/models.mjs`, `tools/sync.mjs`, the B1 entry smoke and the vehicle-model smoke know the Linden.
- **Not done here:**
  - the police scanner has no voice clip for the Linden's name, so it skips the suspect description when the player drives
    one (`src/game/sound/scanner-samples.json` needs a `linden_saloon` clip);
  - DOCS-1 should add the Linden to the Vehicles docs page.

## Verified as the player
All browser runs went through `scripts/gpu-run.mjs` under the build lock, one job at a time. The farm's 5090 was paused for a
playtest, so the runs below ran on this PC (RTX 3080 Ti).

**Gate** (`npm run gate`: a build, then `scripts/gate-smoke.mjs --world=both` on MEDIUM): **PASS**, every check in both worlds.

| check | legacy | real |
|---|---|---|
| boot, walk, drive, shop buy, bus, wanted and chase, swim | PASS | PASS |
| memory (gate budget: heap 950 MB, 440 textures) | PASS, heap 522 MB, 274 textures | PASS, heap 805 MB, 285 textures |
| no page errors | PASS | PASS |

Report: [`runs/gate-report.json`](runs/gate-report.json).

**L1 player car** (`scripts/l1-player-car-smoke.mjs --model=linden_saloon`, new `--model` option): **PASS** on every tier. The
player drives the Linden with real key input up to speed; LOD0 is drawn at the car on every tier.

| tier | top speed | shot |
|---|---|---|
| HIGH | 79.6 km/h | [`l1-high-drive`](shots/l1-high-drive.jpg) |
| MEDIUM | 76.8 km/h | [`l1-medium-drive`](shots/l1-medium-drive.jpg) |
| LOW | 75.1 km/h | [`l1-low-drive`](shots/l1-low-drive.jpg) |
| MINIMAL | 77.1 km/h | [`l1-minimal-drive`](shots/l1-minimal-drive.jpg) |

**Memory** (`scripts/load-memory-probe.mjs --tier=medium`, legacy world, 40 s idle after boot): **PASS**, nothing over budget.

| | this branch | MEM-1 baseline (MEDIUM legacy) |
|---|---|---|
| JS heap | 505 MiB | 478 MiB |
| renderer process peak | 1310 MB | 1388 MB |
| all processes, private | 3628 MB | |
| GPU process, private | 2178 MB | |

The heap is 27 MiB over MEM-1's figure, which was taken on an older master. The renderer stays well under the 2 GB MEDIUM
target. Report: [`runs/load-memory-medium.json`](runs/load-memory-medium.json).

**Unit suite** (`node --test --test-concurrency=3`): **715 of 715 pass**. An earlier run on this branch had one failure in
`tests/slot-batch.test.js` (a hold-cap timing check under load); it passed when run again on its own and in the full rerun.

**After merging master** (`6e6987da`, GameSystems still `4dc4f15`), the gate and L1 ran again on the farm's RTX 5090, and
the unit suite here:
- gate: **PASS**, every check in both worlds (heap 522 MB legacy, 799 MB real);
- L1: **PASS** on every tier, LOD0 at the car. HIGH 49.9 km/h, because a crossing car hit the Linden at 52 km/h on the way;
  MEDIUM 71.9, LOW 70.6, MINIMAL 71.6 km/h;
- unit suite: **728 of 728 pass**.

**Look shots and crash** (`scripts/m1e-shots.mjs --mine=linden_saloon --target=halden_suv`, all four tiers, day 14:00 and night
22:00): **PASS** in both worlds, 8 of 8 runs. On each run the player drives the Linden by key input into a parked Halden SUV
at 38-39 km/h, and the run takes 13 shots: street, chase-cam drive and orbit, crash. The car stands still before and after,
and no shader program links during play. Picks:

| | legacy | real |
|---|---|---|
| day street, HIGH | [`legacy-high-h14-street-mine`](shots/legacy-high-h14-street-mine.jpg) | [`real-high-h14-street-mine`](shots/real-high-h14-street-mine.jpg) |
| day street, MEDIUM | [`legacy-medium-h14-street-mine`](shots/legacy-medium-h14-street-mine.jpg) | [`real-medium-h14-street-mine`](shots/real-medium-h14-street-mine.jpg) |
| day street, LOW / MINIMAL | [`legacy-low-h14-street-mine`](shots/legacy-low-h14-street-mine.jpg), [`legacy-minimal-h14-street-mine`](shots/legacy-minimal-h14-street-mine.jpg) | |
| night street | [`legacy-high-h22-street-mine`](shots/legacy-high-h22-street-mine.jpg) | [`real-high-h22-street-mine`](shots/real-high-h22-street-mine.jpg), [`real-low-h22-street-mine`](shots/real-low-h22-street-mine.jpg), [`real-minimal-h22-street-mine`](shots/real-minimal-h22-street-mine.jpg) |
| chase cam, driving | [`legacy-high-h14-chase-drive`](shots/legacy-high-h14-chase-drive.jpg), [`legacy-medium-h22-chase-orbit`](shots/legacy-medium-h22-chase-orbit.jpg) | [`real-high-h14-chase-drive`](shots/real-high-h14-chase-drive.jpg) |
| after the crash | [`legacy-high-h14-crash-mine`](shots/legacy-high-h14-crash-mine.jpg), [`legacy-high-h22-crash-mine`](shots/legacy-high-h22-crash-mine.jpg) | [`real-high-h22-crash-mine`](shots/real-high-h22-crash-mine.jpg) |

On the street shots the Linden is parked with its lights off; only the DRL is on. On the night crash shots it has just been
driven, so the two projector lenses and the reflector bowl are lit.

**Doors** (`scripts/b1-car-entry-smoke.mjs`): the player walks up and uses F at each door, sits, and leaves again.

| check | HIGH | MEDIUM | LOW | MINIMAL |
|---|---|---|---|---|
| Linden driver entry and exit | PASS | PASS | PASS | PASS |
| Linden front passenger, rear left, rear right: entry and exit | | PASS | | |
| Linden bail out at speed | PASS | PASS | PASS | PASS |
| Linden carjack with passengers | PASS | PASS | PASS | PASS |
| Mote front-passenger carjack, Halden rear-left carjack | PASS | PASS | PASS | PASS |

Shots: [`seated, driver side`](shots/b1-low-seated-driver-side.jpg), [`exit`](shots/b1-low-exit-chase.jpg),
[`front passenger in`](shots/b1-medium-front-passenger-enter-chase.jpg), [`rear left in`](shots/b1-medium-rear-left-enter-chase.jpg),
[`rear left out`](shots/b1-medium-rear-left-exit-chase.jpg), [`rear right seated`](shots/b1-medium-rear-right-seated-side.jpg),
[`bail`](shots/b1-medium-bail-tumble-chase.jpg), [`carjack`](shots/b1-medium-carjack-full-pull-left.jpg),
[`after the carjack`](shots/b1-high-carjack-full-after.jpg).

The first run failed the Linden's driver entry on MEDIUM and HIGH with "Too fast to get in". The smoke spawns each car just
before walking to it, and the first spawn after a tier change loads and compiles the model, so the Linden was still settling
on its springs when F came. The game is right to refuse a moving car; the smoke was too quick. It now waits until the car
stands, using the entry's own test (under 0.4 m/s and 0.5 rad/s), and records the car's motion at F (`entryMotion` in its
report): 0.26 m/s on MEDIUM, 0.20 on HIGH, under 0.001 on LOW and MINIMAL. In the rerun the Linden passed on all four tiers.

Failures that are not the Linden's and also happen on master:
- the Tolvan box van's driver entry (MEDIUM, LOW and MINIMAL in the rerun): flaky on master, see
  [`ast-0`](../../ast-0/README.md);
- "carjack pulls a rolling driver out", on every tier.

## Blind A/B review
Each round pairs the Linden with the Halden SUV (the shipped car M1-E was judged on) in matched `scripts/m1e-shots.mjs` frames:
eight sheets (two worlds, day 14:00 and night 22:00, street and crash views), one row per tier, 32 rows. Which side is the
Linden is shuffled per row (`key.json`). A fresh reviewer agent with no context scores each side 1-5 for realism against its
tier and lists defects; it is not told which car is new. Two of the three allowed rounds were used.

| round | build | Linden | Halden | Linden preferred | day street | day crash | night street | night crash |
|---|---|---|---|---|---|---|---|---|
| 1 | GameSystems `63310c0` | 3.00 | 2.19 | 32 of 32 | 3.0 / 3.0 | 3.0 / 1.9 | 3.0 / 2.0 | 3.0 / 1.9 |
| 2 | GameSystems `4dc4f15` | **3.25** | 2.06 | 32 of 32 | **4.0** / 3.0 | 3.0 / 1.3 | 3.0 / 2.3 | 3.0 / 1.8 |

(Linden / Halden means per view.) Sheets, keys and scores: [`blind/round1/`](blind/round1/), [`blind/round2/`](blind/round2/).
Round 2's reviewer was also told the lamp state, which is the same for both cars: parked cars on street sheets have their
lights off, and on crash sheets the car just driven may have its lamps on.

**Round 1 found, and round 2 fixed** (all in GameSystems `8e4e43f` and `4dc4f15`):
1. **Matte, clay-like paint with almost no reflections.** An export bug in carkit, not the paint: glTF follows a Mix Shader
   into the first BSDF it finds, and `backface_interior`'s render-only inside shader went out as `Paint` and `Cavity_Black`
   (a rough black dielectric, no clearcoat). The export now relinks every material to its own Principled, so `Paint` leaves
   as metal .48, rough .40 with a clearcoat, and M1-E gives it the metallic finish. The Skarv GT has
   since been re-exported with the fix (GameSystems `d4e5540`). **The P1 sample sedan still carries the bug in its GLB and
   needs a re-export.**
2. **Black rims merging with the tyres.** The machined alloy is a full metal, which a runtime with no environment map draws
   near black. New carkit wheel finish `painted` (a silver lacquer, metal .45); the Linden uses it, other cars keep `machined`.
3. **Night: only the thin DRL lit, the headlamps dark.** The low-beam emitters were discs 9 mm behind the back of each
   projector barrel, deep in a tunnel; off axis they showed as specks. New carkit head-lamp options: `proj_emit: 'lens'` puts
   the emitter right behind each lens over its whole aperture, and `bowl_lit` makes the reflector bowl a low-beam reflector
   on the head channel. Lit, the lamp now shows two discs and the bowl.

**Round 2's remaining points on the Linden**, not changed here:
- the grille box sits proud of the bumper and reads as stuck on, and the polished strip under the bumper reads as a loose
  bar: both are part of the approved direction-B design, so they are for the owner to decide on;
- night paint is near black with weak reflections: neither world has an environment map, which is M1-E's area;
- the crushed grille looks melted while the plate and lower trim stay clean: that is the damage system's deformation, not the
  model.

**Brand resemblance** (reviewer, round 2): "no exact copy", but the tall chrome-framed grille with horizontal bars and the
upright nose recall a Hongqi H9 or Chrysler 300C, and the slim swept LED lamp recalls a Hyundai Grandeur or Genesis G90.
Round 1 named the Hongqi H9, the Chrysler 300 and the Toyota Crown, also as not a direct copy. These are family resemblances
of the formal-saloon class (an upright grille of horizontal bars, slim lamps), not a brand's trade dress: there is no
badge, no grille outline shared with any of those cars, and no lamp graphic copied from them.

## Renders
GameSystems `4dc4f15`, `scripts/carkit_build.py --vehicle linden_saloon --stage full`, Cycles on the CPU, 128 samples, 1440x900,
the carkit studio. The paint is the seed's studio slate, for renders only. The three zebra renders are from `63310c0`; the
body has not changed since. The studio renders show the car by day: the head channel (projectors and bowl) is lit only
in the game, so see the night shots below for the lamps at night.

| view | file |
|---|---|
| 3/4 front | [`renders/linden_front34.jpg`](renders/linden_front34.jpg) |
| side | [`renders/linden_side.jpg`](renders/linden_side.jpg) |
| 3/4 rear | [`renders/linden_rear34.jpg`](renders/linden_rear34.jpg) |
| low 3/4 | [`renders/linden_low34.jpg`](renders/linden_low34.jpg) |
| chase camera height | [`renders/linden_chase.jpg`](renders/linden_chase.jpg) |
| nose | [`renders/linden_nose.jpg`](renders/linden_nose.jpg) |
| tail | [`renders/linden_tail.jpg`](renders/linden_tail.jpg) |
| headlamp | [`renders/linden_headlamp.jpg`](renders/linden_headlamp.jpg) |
| tail lamp | [`renders/linden_taillamp.jpg`](renders/linden_taillamp.jpg) |
| doors, bonnet and boot open, 3/4 front | [`renders/linden_open34_open.jpg`](renders/linden_open34_open.jpg) |
| doors and boot open, 3/4 rear | [`renders/linden_openrear_open.jpg`](renders/linden_openrear_open.jpg) |
| zebra, high 3/4 | [`renders/linden_zebra_hi34.jpg`](renders/linden_zebra_hi34.jpg) |
| zebra, 3/4 front | [`renders/linden_zebra_front34.jpg`](renders/linden_zebra_front34.jpg) |
| zebra, side | [`renders/linden_zebra_side.jpg`](renders/linden_zebra_side.jpg) |

## Known minor defects
Both are only visible in close-up renders, not at in-game distances:
1. In the tail lamp, the bare reflector between the amber and reverse cells shows through the clear lens as a small grey
   square, about 1 cm across ([`taillamp`](renders/linden_taillamp.jpg)). It is the lamp unit's `Chrome_LampReflector`, found by
   tracing camera rays through it.
2. The rear plate recess has a small notch at one edge ([`tail`](renders/linden_tail.jpg)).

## Commits
**GameSystems** (`car/lux`, pushed to `main` at `4dc4f15`):
- `fe34201` linden_saloon: mesh row through the rear reflectors
- `085c584` direction B only, look-gate fixes; carkit cabin hard points, multi-spoke rim, clip check
- `1757da6` LOD0-2 export, sidecars, anchors and catalog entry
- `88a2593` carkit lamps: crowned lens normals without the flange, tilt smoothed
- `97c3582` horizontal-blade grille, bonnet crease ramp over 30 cm
- `63310c0` re-export LOD0-2 (lens normals, blade grille, bonnet)
- `8e4e43f` carkit: export each material's own Principled; painted alloy rims; lit projector lenses (blind round 1)
- `4dc4f15` carkit: painted alloy tone

**Asset sources** (`design.blend` on the asset remote): `3151769`, `94d43b9`, `8c09db1`, `c751d90`.

**OpenCity** (`car/lux`):
- `5d1b0e5a` the Linden joins the city (catalog, traffic, parking, sound, damage rig, car actions, smokes)
- `60c0a604`, `99230f99` merges of master
- `54032db9` `l1-player-car-smoke.mjs --model=`
- `09882f3f`, `00c1e6cd` vendor GameSystems `d69d4e9`, then `4dc4f15`
- `404b4670` this evidence, and the B1 smoke's wait for a parked car to stand before F
- `6e6987da` merge of master (LOOK-1, R4-3, AST-0 and the fresh-page smokes), vendor GameSystems `4dc4f15`
- `2f830e45` and this README: the checks after that merge; master fast-forwards to this branch
