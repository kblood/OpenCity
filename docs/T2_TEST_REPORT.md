# OpenCity P2/P3 independent test report

Date: 2026-12-01  
Scope: P2 driving (`7b0ff89`) and P3 combat (`c292fea`), using the synced `vehicle-dynamics` extension.  
Environment: Chrome 158.0.8127.88, headless, ANGLE SwiftShader, 1280×800; these frame times are software-rendered and are not GPU or headset results.

## Commands and outcomes

| Check | Result |
|---|---|
| `npm run sync` | Pass: 0 differences across 17 extensions, Aster assets and Contracts; imports checked: adapters, ai, avatar, character-cc, checkpoint, fire-fx, flow, gore, hitreact, host, humanoid, pools, smoke, thermal, vehicle, vehicle-dynamics. |
| `npm run sync -- --check` | Pass: 0 differences across the same inputs. |
| `node --test` | Pass: 21 passed, 0 failed, 0 skipped; 193 ms. |
| `npm run build` | Pass: Vite 8.3.3; 145 modules; built in 458 ms. Warnings: unresolved `new URL('./assets/')`, `node:worker_threads` externalized for browser compatibility, and 1.29 MB minified entry chunk (>500 kB advisory). |
| `npm run test:browser` | Pass on the completed full run; Chrome loaded in 6.26 s; no console, page, or asset errors. |

The first overlapping browser-smoke retry collided with the original run on port 5328 and timed out while waiting for a driving frame. The original, uninterrupted run completed afterward and passed. Use its completed report for the measurements below.

The requested `P2_NOTES.md`, `P3_NOTES.md`, and `T0_TEST_REPORT.md` were not present at the repository root or under `docs/`; this report uses the available README, `docs/PLAN.md`, smoke scripts, and live results.

## Coverage and observations

- **Driving:** stepped down/up a curb; camera shortened at a building; player capsule stopped at a wall; entered an Aster; drove a scripted plaza lap (max 8.44 m/s); hit a concrete building at 9.77 m/s; impact reduced car health to 0.920; looked back; tested reverse; stopped and exited; quick-loaded driving pose, fuel, health, and driver seat; quick-loaded an on-foot checkpoint. A rolling unoccupied car hit the player and emitted the knock-down event.
- **Camera and LOD:** camera stayed outside building volumes in tested poses. Runtime tier switching completed 24 times; renderer resource counts remained geometries 151, textures 266, materials 147. Parked-world idle sample was 750 ms/tier: physics steps 0 and camera sweeps 0 in all tiers; suspension ray delta 0. Reported body counts were 13 at idle (11 static) and 12–14 during sampled driving, depending on tier. This supports idle suspension sleeping for this seeded scene; it does not prove there are no visual pops in every pass-by configuration.
- **Combat:** pistol hit a pedestrian and triggered a hit reaction; nearby pedestrians heard the shot and at least one fled. Timed reload, reserve transfer and an ammo pickup worked. Weapon wheel selected the Tern and its semi/auto selector toggled. Rear tank damage created a sourced petrol leak; the engine burned and exploded, disabling the car and killing the player; hospital respawn restored health to 100 and armor to 40. A moving car hit a pedestrian and activated a physical ragdoll.
- **Not exercised in this pass:** high-speed weaving between buildings; parked-car collision; rollover/stuck recovery; exit next to a wall or while still rolling; refusing entry to burning/destroyed cars; entry while under fire; quick-save/load during an active fire; bullet blocking by cars; cover-corner aiming; reload interruption and weapon switching mid-reload; ammo-cap boundaries; pedestrian despawn; maximum simultaneous ragdolls; gore/decals caps; multi-car explosion chain and its frame-time spike; player death while seated; and a 10-minute scripted memory soak. The completed run did not collect JS heap data. Combat frame samples were collected while aiming, not during a combined active firefight plus explosion.

## SwiftShader measurements

Intervals are per rendered frame (median / p95 / max, milliseconds). Samples were short and render counts are shown; they are not statistically robust performance targets.

| Mode | Tier | Median / p95 / max ms | Renders |
|---|---|---:|---:|
| Idle/walking | HIGH | 357.5 / 393.2 / 393.2 | 4 |
| Idle/walking | MEDIUM | 379.7 / 379.7 / 379.7 | 3 |
| Idle/walking | LOW | 178.8 / 214.2 / 214.2 | 5 |
| Idle/walking | MINIMAL | 105.2 / 108.2 / 108.2 | 10 |
| Driving | HIGH | 462.7 / 471.4 / 471.4 | 5 |
| Driving | MEDIUM | 234.0 / 240.3 / 240.3 | 9 |
| Driving | LOW | 188.3 / 198.4 / 198.4 | 11 |
| Driving | MINIMAL | 114.2 / 133.5 / 133.5 | 17 |
| Combat aiming / ambient pedestrians | HIGH | 423.2 / 427.3 / 427.3 | 7 |
| Combat aiming / ambient pedestrians | MEDIUM | 242.7 / 383.3 / 383.3 | 10 |
| Combat aiming / ambient pedestrians | LOW | 198.5 / 241.2 / 241.2 | 13 |
| Combat aiming / ambient pedestrians | MINIMAL | 98.6 / 126.6 / 229.4 | 24 |

At idle, draw calls ranged from 68 (MINIMAL) to 166 (HIGH), triangles from 143,497 to 428,418, with 11 static bodies. Driving ranged from 119–217 draw calls, 154,895–529,925 triangles, and 960–2,620 suspension rays during tier samples. These timings are poor in absolute terms but come from SwiftShader; no GPU or headset performance claim follows.

## Bugs, severity, and fixes

No clear small P2/P3 code defect reproduced in the completed smoke. No game code was changed. The warning-level build items are recorded above; they did not fail the build or browser smoke. The unexercised cases listed above remain test gaps, not confirmed bugs.

## P4 recommendation

**GO for P4 implementation; NO-GO for treating P2/P3 as fully signed off.** Core driving and combat flows and the required sync/build/browser smoke passed, and idle physics stayed stopped in the sampled scene. Keep P4 acceptance gated on the missing safety/edge cases, explosion-chain timing, and a 10-minute memory soak with renderer and heap measurements. SwiftShader results are not suitable as a device-performance gate.
