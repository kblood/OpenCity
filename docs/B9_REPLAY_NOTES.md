# B9 crash replay and photo mode

- **V** opens Crash Replay on High, Medium and Low. The pause menu opens the same viewer. Use the timeline, 0.25×, 0.5× or 1× playback, and the orbit, chase or free camera. Gold ticks mark significant contacts involving the player's car and explosions.
- **Z** or **Photo mode** in the pause menu freezes the live scene. Drag to look, use WASD to move, Q and E to change height, and Shift for faster travel. The camera can move up to 24 m from the player and sweeps against city collision geometry, including highway structures. Field of view, roll and exposure are available on every tier. High and Medium also offer depth of field and a focus distance. **Save PNG** exports the game canvas at its current backing resolution.

## Recording and playback

| Tier | Samples/s | Total cars | People | Loose debris | Radius |
|---|---:|---:|---:|---:|---:|
| High | 15 | 14 | 20 | 12 | 64 m |
| Medium | 12 | 10 | 12 | 8 | 52 m |
| Low | 8 | 5 | 6 | 4 | 35 m |
| Minimal | Disabled | 0 | 0 | 0 | — |

Recording reuses a 302-slot ring and runs after the ordinary pose updates. It keeps the nearest entities within the tier caps and prioritizes the occupied car or on-foot player. Each eligible render copies into preallocated slots. Active gameplay supplies the normal cadence, and throttled idle frames supply stationary snapshots. Playback interpolates position, orientation, wheel pose and panel fraction. Pedestrian slot generation prevents interpolating between two people after a reuse.

Damage revisions share immutable copies of the live car's bounded contact history. The event ring timestamps changes independently of the transform cadence, so an impact applies its deformation at the contact and rewinding rebuilds from the earlier revision. Glass and lamp events carry part IDs. Replay reuses the vehicle deformer and damage rigs for those visual changes. Loose debris uses its recorded world transform with simplified geometry. The viewer recreates smoke, fire and explosions from recorded stages and discrete events. Pedestrians and seated occupants use lightweight figures animated from recorded movement and state.

The replay scene owns its vehicle instances and effects. Archived poses and hit records survive tile unloads without references to retired meshes or physics bodies. The scene uses the frozen live sky and weather and streams visible city tiles around the recorded position. Photo mode draws the frozen live scene from a separate camera. Both modes use the paused game clock. Leaving restores the live view and resumes at its existing physics state.

## Verification

The player check runs with `node scripts/b9-capture-smoke.mjs` after a production build. It uses hardware Chromium, the existing test fixtures for starting positions and normal keyboard and mouse controls for driving, scrubbing, orbiting and saving. Results go to `test-results/b9/`.
