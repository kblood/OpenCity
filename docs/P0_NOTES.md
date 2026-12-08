# OpenCity P0

## City and runtime

- The default seed, 1704, generates a 6 × 6 grid with 48 m spacing, two-way roads, crosswalks, curbs, 140 buildings and a plaza. Building masses, facade planes, roof trim, trees and road markings are instanced by chunk.
- Cannon uses 11 static bodies for 185 box shapes. That includes the asphalt, nine compounds for sidewalks, buildings and planters, and a perimeter compound. The player's rotation-locked compound capsule brings the total to 12 bodies in every tier.
- The player uses the Contracts CharacterCreator model with an OpenCity outfit and the GameSystems idle, walk, run and fall clips. Cannon advances at a fixed 120 Hz during movement, with an interpolated view. The camera performs one padded segment sweep when its target or orbit changes. It retracts immediately against buildings and eases outward when clear.
- Every tier adjusts draw distance and facade or roof detail. HIGH caches a local building shadow map. HIGH and MEDIUM target up to 12 renders per second for idle animation. LOW and MINIMAL suspend rendering once the view settles. The fixed-step simulation sleeps when the player is grounded and stationary.

## Integration contracts

- `generateCity()` returns `laneGraph` and `spawns`. The default graph has 49 intersections, 336 endpoint nodes, 168 directed lane edges and 428 intersection connectors. Coordinates are XZ metres, `direction` is an XZ unit vector, and `speedLimit` is in m/s. A connector describes a straight segment or an ordered quadratic Bézier path. Each intersection lists incoming and outgoing lane edge IDs. Vehicle spawns lie at lane midpoints and include a lane ID and yaw. Separate sidewalk spawns are available.
- The player controller exposes `setInputEnabled(boolean)`, `getPose()` and `teleport({ position, yaw })`. Position refers to the capsule base in world metres. Yaw is in radians from +Z. Teleport clears velocity, places the view behind the new facing, and lets the capsule settle on the next physics step. The input toggle clears pending movement and releases pointer lock.
- The current sleep condition depends on the player. When moving vehicles or traffic are added, their activity must also keep fixed-step simulation running.

## Verification

`npm install` and the production build passed. The first dependency install reported three high-severity dev dependency findings through Puppeteer. Updating Puppeteer to 25.19.0 cleared them while keeping the specified Three.js, Cannon and Vite versions. The seven `node --test` tests passed. A clean sync probe verified that `--check` reports differences without writing, a subsequent sync resolves them, and an undeclared extension import fails the graph check. The final build and smoke used freshly synced copies after concurrent upstream changes to adapters and vehicle.

The production smoke passed in Chrome 158.0.8127.88 on Windows using ANGLE SwiftShader at 1280 × 800 and DPR 1. It verified the avatar load, all runtime tiers, pointer lock and mouse look, walking and sprinting, jump and landing, curb traversal, building collision, camera retraction and the input toggle. It recorded zero console, page or asset errors.

Draw counts below are from the default spawn where the camera faces north. These measurements describe the software-rendered smoke, which also writes a screenshot per tier.

| Tier | Draw distance | Steady calls | Steady triangles | Static bodies | Idle camera sweeps/frame | Idle frames in 750 ms |
|---|---:|---:|---:|---:|---:|---:|
| HIGH | 205 m | 44 | 44,415 | 11 | 0 | 3 |
| MEDIUM | 135 m | 37 | 43,471 | 11 | 0 | 5 |
| LOW | 88 m | 32 | 42,807 | 11 | 0 | 0 |
| MINIMAL | 56 m | 25 | 40,435 | 11 | 0 | 0 |

The HIGH shadow refresh brought the frame total to 58 calls and 47,611 triangles. All tiers recorded zero idle physics steps. The moving-camera check measured one sweep per frame. The tested building reduced the camera boom to 0.26 m and stopped the capsule with 0.34 m of clearance from the wall.

## Known gaps

- Health, weapon, wanted and minimap HUD slots are placeholders. Driving, traffic, combat, missions and saves belong to later phases.
- All tiers use the same CharacterCreator mesh, which accounts for most triangles in the spawn view. WebXR and headset performance await hardware testing. The independent 30/60/90 FPS determinism review is scheduled for T0.
- Vite reports a default asset URL in the vendored provider, a browser-externalized Node import in the unused cloth worker, and the roughly 1 MB minified entry chunk. The game supplies its own synced avatar asset URL and leaves cloth off.
