# B9 crash replay and photo mode

- **V** opens Crash Replay on High, Medium and Low. The pause menu opens the same viewer. Use the timeline, 0.25×, 0.5× or 1× playback, and the orbit, chase or free camera. Gold ticks mark significant contacts involving the player's car and explosions. If the clip contains a player impact, the viewer opens two seconds before the latest one.
- **Z** or **Photo mode** in the pause menu freezes the live scene. Drag to look, use WASD to move, Q and E to change height, and Shift for faster travel. The camera can move up to 24 m from the player and sweeps against city collision geometry, including highway structures. Field of view, roll and exposure are available on every tier. High and Medium also offer depth of field and a focus distance. **Save PNG** exports the game canvas at its current backing resolution.

Both shortcuts can be changed in Controls. **I** remains available for existing bindings.

## Recording and playback

| Tier | Samples/s | Total cars | People | Loose debris | Radius |
|---|---:|---:|---:|---:|---:|
| High | 15 | 14 | 20 | 12 | 64 m |
| Medium | 12 | 10 | 12 | 8 | 52 m |
| Low | 8 | 5 | 6 | 4 | 35 m |
| Minimal | Disabled | 0 | 0 | 0 | — |

Recording reuses a 302-slot ring and runs after the ordinary pose updates. It keeps the nearest entities within the tier caps and prioritizes the occupied car or on-foot player. Each eligible render copies into preallocated slots. Active gameplay supplies the normal cadence, and throttled idle frames supply stationary snapshots. Playback interpolates position, orientation, wheel pose and panel fraction. Pedestrian slot generation prevents interpolating between two people after a reuse.

Damage revisions share immutable copies of the live car's bounded contact history. A 1,024-entry event ring timestamps changes independently of the transform cadence, so an impact applies its deformation at the contact and rewinding rebuilds from the earlier revision. Glass and lamp events carry part IDs. Replay reuses the vehicle deformer and damage rigs for those visual changes. Loose debris uses its recorded world transform with simplified geometry. The viewer recreates smoke, fire and explosions from recorded stages and discrete events. Pedestrians and seated occupants use lightweight figures animated from recorded movement and state.

The replay scene owns its vehicle instances and effects. Archived poses and hit records survive tile unloads without references to retired meshes or physics bodies. The scene uses the frozen live sky and weather and streams visible city tiles around the recorded position. Photo mode draws the frozen live scene from a separate camera. Both modes use the paused game clock. Leaving restores the live view and resumes at its existing physics state.

## Verification

The player check runs with `node scripts/b9-capture-smoke.mjs` after a production build. It uses hardware Chromium, the existing test fixtures for starting positions and normal keyboard and mouse controls for driving, scrubbing, orbiting and saving. Results go to `test-results/b9/`.

The final hardware capture passed on an RTX 3080 Ti with ANGLE D3D11, seed 1704, Jolt, and 1280 × 800 at DPR 1. The game booted at its default Medium setting. The wall contact registered 71.9 km/h. The moving-traffic contact registered 54.2 km/h and the replay showed damage on both cars. At 0.25×, the wall and traffic runs changed from a clean body to 12 deformed meshes on the player's car. The traffic target showed 17. Scrubbing back restored the clean bodywork. The simulation clock, step count, chassis pose and health stayed fixed while the viewer was open. The clock resumed on exit. [Final hardware report](../test-results/b9/report.json)

The recorder timings surround only the synchronous snapshot copy on accepted samples. The test drives four short legs per tier using the established driving benchmark fixture and keyboard throttle, with ordinary traffic and pedestrian activity. The browser clock is quantized to approximately 0.1 ms in this run.

| Tier | Samples | Cars / people / debris at observed peak | CPU p50 / p95 / max | Clip |
|---|---:|---:|---:|---:|
| High | 280 | 14 / 20 / 9 | 0.10 / 0.20 / 0.40 ms | 20.00 s |
| Medium | 237 | 10 / 12 / 8 | 0.10 / 0.20 / 0.40 ms | 20.00 s |
| Low | 157 | 5 / 6 / 0 | 0.10 / 0.20 / 0.40 ms | 20.00 s |
| Minimal | 0 | 0 / 0 / 0 | — | Recording disabled |

`npm test` passed 375 tests. `npm run build` passed with GameSystems `fix/visible-deformation` at `4a5271e`, and `npm run sync -- --check` found zero differences. The capture checked all four photo tiers and a saved PNG on Medium. The High and Medium panels include focus and depth-of-field controls. The Low and Minimal panels omit them. [High](../test-results/b9/high-photo-mode.png) · [Medium](../test-results/b9/medium-photo-mode.png) · [Low](../test-results/b9/low-photo-mode.png) · [Minimal](../test-results/b9/minimal-photo-mode.png)

The 300-second Medium city loop at seed 1704 passed every watchdog rule on the final production bundle (`index-CTrvpI4C.js`). It recorded 306.98 seconds, 36 completed trips and 17.6 ms frame p95 on D3D11. It dropped zero samples and logged zero errors or hard anomalies. Three stuck events and two state-duration events stayed under their soft thresholds. [City loop summary](../test-results/city-loop/2026-12-03T17-20-07.739Z/summary.json)

The hardware B5 smoke passed map placement, GPS arrival and gamepad controls. The **I** rebind persisted after reload alongside the other settings. [Map and controls report](../test-results/b5/report.json)

The hardware vehicle-damage smoke passed the smoke and fire stages, checkpoint restoration, detachable parts and a four-car explosion chain. The B9 capture exercised the replayed wall fire. A dedicated explosion rewind capture remains unverified. [Vehicle damage report](../test-results/opencity-damage/report.json)

### Screenshot review

- The wall orbit pair shows the intact hood on approach. At 0.25× after contact the hood and windscreen have separated, the engine bay is exposed against the wall, and the engine is burning. The chase capture looks down the approach from behind the car. [Before impact](../test-results/b9/wall-orbit-before.png) · [After impact](../test-results/b9/wall-orbit-after.png) · [Chase](../test-results/b9/wall-chase.png)
- The traffic orbit pair shows a sharp crease in the green Aster's front corner at contact. The struck car is partly cropped at the lower right in that frame. The chase view shows both cars and the crossing traffic on approach. I lowered the replay driver pose after the first capture showed the head clipping through the Aster's roof. [Before impact](../test-results/b9/traffic-orbit-before.png) · [After impact](../test-results/b9/traffic-orbit-after.png) · [Chase](../test-results/b9/traffic-chase.png)
- The saved 1280 × 800 PNG shows the Aster from behind at the wall. The flame lights the far edge of the roof and the building windows are softly out of focus. The image contains the game canvas alone. [Saved wall photo](../test-results/b9/wall-photo.png)
