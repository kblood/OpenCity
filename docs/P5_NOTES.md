# P5 vehicle fleet

The Aster Sedan remains the schema 1 starter car. The Vireo Coupé, Mote Hatch and Halden SUV use schema 2 definitions from GameSystems. OpenCity's sync mirrors the GLBs and both sidecars for each model. Seeded parking keeps the original starter location and puts each model in at least one of the ten slots. The original `aster-*` IDs identify parking slots in existing saves. Civilian traffic weights are 35 Aster, 18 Vireo, 30 Mote and 17 Halden. Police dispatch and roadblocks use navy Haldens with the existing light bars and pursuit sirens.

OpenCity uses the model's dimensions, dynamics, part pivots, seat anchors and cargo definition. Nearby rail traffic becomes a physical car under the existing traffic scheduler. The same model and tint carry over when the driver is ejected. Tire hits use the live hubs, including on the kinematic traffic tier. The schema 2 traces leave cutouts for the wheel arches. Rollover recovery and engine effect positions scale with the model.

F enters or exits. Shift+F selects the nearest passenger seat. Rear access in the Vireo and Mote uses the corresponding front door and requires the front seat to be empty so it can fold. E toggles the nearest reachable door, hood or cargo panel. When the rear panel is open and the car is stopped, X boxes up to one magazine of the selected weapon's reserve ammo and T returns a box to reserve if there is room. Each box adds its mass to both the GameSystems drivetrain and Cannon body. K and L save and restore the model, panel state, cargo, ammunition and collected pickups. The quick slot still accepts pre-P5 Aster checkpoints.

## Streaming

The selected car renders at LOD0. Close unoccupied cars can use LOD0, with LOD1 for nearby cars and LOD2 at greater distance. MINIMAL skips automatic LOD0 for unoccupied cars. The switch distances have hysteresis. Aster uses its existing low export for both lower tiers. GLB loads are asynchronous and start when a car enters range. An already displayed model stays on screen until its replacement binds. Model clones share source geometry, textures and static materials. Paint and changing lamp state have per-instance materials.

Each group runs from LOD0 to LOD2 and counts the GLB contents.

| Model | Triangles | Materials | Textures | GLB MiB |
|---|---|---|---|---|
| Aster | 237,307 / 79,803 / 79,803 | 17 / 17 / 17 | 0 / 0 / 0 | 5.33 / 2.24 / 2.24 |
| Vireo | 136,360 / 41,492 / 7,306 | 23 / 12 / 4 | 4 / 2 / 3 | 4.75 / 2.25 / 0.83 |
| Mote | 139,908 / 44,344 / 7,512 | 23 / 11 / 4 | 30 / 11 / 2 | 14.81 / 3.62 / 0.79 |
| Halden | 155,934 / 42,956 / 7,418 | 23 / 12 / 4 | 5 / 3 / 2 | 8.84 / 3.50 / 0.84 |

| Quality | Civilian traffic cap | Traffic physics body cap | Traffic draw radius |
|---|---:|---:|---:|
| HIGH | 22 | 5 | 84 m |
| MEDIUM | 15 | 3 | 65 m |
| LOW | 9 | 2 | 50 m |
| MINIMAL | 5 | 0 | 39 m |

## Renderer and heap measurements

The pre-P5 production build at `fbef18b` and the P5 production build ran on Chrome 158.0.8127.88 with ANGLE SwiftShader at 1280 × 800. Each tier started on a fresh page at the default spawn with ambient traffic enabled. The numbers are medians of five snapshots taken after 10 seconds of pointer-locked traffic, 0.5 seconds apart. Geometries, textures, draws and triangles come from Three.js renderer counters. Heap is Chrome’s JavaScript used size after collection, in MiB.

| Tier | Geometries | Textures | Draw calls | Triangles | JS heap (MiB) | Visible-range traffic / bodies |
|---|---:|---:|---:|---:|---:|---:|
| HIGH | 229 → 272 | 295 → 297 | 508 → 432 | 785,595 → 640,869 | 34.32 → 34.98 | 15 / 5 |
| MEDIUM | 152 → 261 | 149 → 153 | 354 → 285 | 458,680 → 381,231 | 31.99 → 33.09 | 11 / 3 |
| LOW | 152 → 195 | 148 → 150 | 106 → 106 | 217,719 → 217,719 | 30.97 → 31.25 | 3 / 2 |
| MINIMAL | 153 → 153 | 148 → 148 | 101 → 101 | 215,203 → 215,203 | 29.71 → 29.66 | 1 / 0 |

Arrows show pre-P5 to P5. The visible-range traffic and body counts matched in both samples. HIGH spent 15% fewer draws and MEDIUM spent 19% fewer. MEDIUM had the largest heap increase at 1.09 MiB and the largest increase in resident renderer geometries at 109. LOW and MINIMAL draw counts describe the fixed spawn view, with much of the traffic outside the camera frustum.

The first rendered frame arrived at 6.20 → 6.13 seconds on HIGH, 4.70 → 4.35 on MEDIUM, 3.69 → 4.01 on LOW and 3.77 → 3.84 on MINIMAL. These are individual startup samples. The newer models' LOD0 GLBs were never requested during the stationary benchmark. HIGH and MEDIUM requested the existing Aster LOD0 because the nearby starter was already within close range.

## Driver side

All four models place the driver and the steering wheel on the physical right. With GLB +Z forward and +Y up, the vehicle's right vector is forward × up, or −X. At zero yaw the browser drove each model through its authored `door_fl` and sampled the entry and occupied seat on that side. The same authored coordinates govern NPC placement, ejection and hit labels.

| Model | Driver entry local X | Driver seat local X |
|---|---:|---:|
| Aster | −1.420 m | −0.430 m |
| Vireo | −1.432 m | −0.375 m |
| Mote | −1.400 m | −0.360 m |
| Halden | −1.400 m | −0.400 m |

For a physical left-hand-drive fleet, GameSystems would need to make +X left in its +Z-forward convention. In the four `scripts/car_*.py` generators, move the driver controls, cluster and seat role to the +X front seat. Swap the left/right labels of the door, steer, wheel, tire and lamp nodes, keeping the hinge axes and opening directions paired with their physical panels. Update the part sidecars, `Seat_*` markers, entry and exit anchors, and shared-door fold assignments together. Change the lateral signs paired with wheel labels in `extensions/vehicle/physics.js` and `extensions/vehicle-dynamics/{solver,tires}.js`, and align the left/right damage zones, lamp channels, compression names and docs. Regenerate all GLBs and sidecars. Keep the existing schema 1 descriptors available for old saves and version the regenerated Aster definition. Migrate saved door, wheel, damage and seat indices so legacy checkpoints retain their physical positions and tire condition.

## Checkpoint compatibility

A browser quick-load restored all ten Asters and their parked poses from a save captured on the pre-P5 build at `fbef18b`. A separate browser reload restored a Vireo that did not exist in the fresh scene, including its open trunk, 0.58 kg ammo box and ammunition reserve. The regular driving smoke exercises the Aster's forward and reverse controls, checkpoint fuel and damage, and a seated and on-foot reload.

## Verification

| Check | Result |
|---|---|
| `npm run sync -- --check` | 0 differences across 17 extensions and mirrored assets |
| `node --test` | 37 passed |
| `npm run build` | Passed. Vite reported the existing asset URL, cloth worker externalization and chunk size warnings. |
| `npm run test:browser` | 52 passed with zero console, page or asset errors |

The browser drove every model, checked driver and rear-seat access, toggled the hood and rear panel, stored and took ammo, quick-loaded the cargo and matching reserve, punctured a tire and completed a moving carjack. It also checked a mixed-model explosion chain, rollover recovery and Halden pursuit and roadblock dispatch. The LOW flow check recorded 19 junction traversals in 60.04 seconds with zero gridlock recoveries. Four Aster LOD switches held at 277 renderer geometries, with one request per Aster GLB.

## Open items

- The Vireo and Mote exports provide seat markers and the fold rule. Rear access checks that the front seat is empty and reports the fold in the HUD. To animate it, GameSystems would need separate front seatback meshes under hinge nodes in the visible LODs, with fold angle or clip metadata associated with each front seat. The visual binding could then apply the fold during the entry and exit animations.
- Aster's low GLB is shared across LOD1 and LOD2. A dedicated far mesh with the existing pivots would reduce its distant geometry and draw workload.
- The renderer measurements use software rendering. A hardware GPU and headset were outside this run.
