# B8 smashable street props

Lamp posts, hydrants, bins, benches and fences break when a car (or a running player) hits them. Bollards are heavy and stop the car. The rules and the physics live in the GameSystems `smashables` extension (`extensions/smashables`, with hide/show-by-id added to `static-instances`); OpenCity hosts them in `src/game/props/`.

## What happens

| Prop | Breaks at (car / on foot) | Result | Cost to the car |
|---|---|---|---|
| Lamp post | 5 m/s / never | Snaps at the base and falls as a rigid pole; the light, its pool and the local light for it go out | 14 % of its speed (max 3 m/s), dent 0.12 x speed, a little health damage |
| Hydrant | 4.5 m/s / never | The body pops off and tumbles, the cap flies, a stub stays; a water jet sprays for 20 to 30 s with a looping spray sound | 10 %, dent 0.10, a little damage |
| Bin | 0.8 m/s / 1.1 m/s | Knocked over, rolls, settles | 3 %, dent 0.035 |
| Bench | 1.5 m/s / 4.6 m/s (a run) | Tumbles | 6 %, dent 0.06 |
| Fence | 2 m/s / never | A section tumbles | 5 %, dent 0.045 |
| Bollard | never | Static compound in the city physics; the car stops against it | full crash through the existing path |

Measured on the GPU (Aster sedan, 1.5 t, held W/A/D, about 48 km/h at the break), speed lost in the first frames after the break: lamp 4.6 to 5.5 km/h, hydrant 4 to 4.5, bench 2.3, fence 1.8 to 2, bin 1 to 1.2. The bollard takes the car from 49 km/h to 0 and crumples the front (31 % damage on the HUD).

The car damage goes through the existing `vehicle:crumple` event (`vehicles.propImpact`): `recordImpact` stores it, the deformation visual dents the hull at the contact point, and `dynamics.damageBody` takes the health. The dent size is the reduced scale (`dent`), not a full crash. The normal points out of the car at the prop.

## Design

- **Props are bodiless records.** 350 props on the core map, 1016 on the expanded one (63/165 lamps, 36/100 hydrants, 72/200 bins, 35/66 benches, 144/400 bollards, 0/85 fences). `layout.js` places them from the city seed, so they are the same every run. Lamps follow the poles that `city/view.js` always drew.
- **A swept footprint test breaks a prop one step before contact**, from the mover's position, velocity and half extents. Only movers within 40 m are looked at. Cars count only when they move faster than 1.5 m/s, plus the one the player drives.
- **Static bodies are armed lazily.** A prop only gets a collision body while a mover is near it, so the idle world holds none. A prop that breaks swaps to a dynamic body.
- **Loose bodies are the only dynamic ones**: group 32 / mask 33, so they land on the city and bounce off each other, but they never push a car or catch a wheel ray. The cap is MINIMAL 0, LOW 12, MEDIUM 24, HIGH 36; past it the oldest loose piece is removed (`prop:gone`; the broken prop stays gone until its tile resets). They settle, sleep and keep their pose.
- **Drawing**: one `static-instances` batch per prop kind, with `cellSize: Infinity` (one draw each, no culling needed at these sizes). Breaking a prop hides its instance (zero scale) and a pooled loose mesh takes over; `reset` shows it again. Lamps hide their pole, arm, bulb and pool in the four lamp batches.
- **Water jet**: one `Points` draw for all jets. The particles are computed from time in `update`, no per-particle objects. LOW 20 particles x 2 jets, MEDIUM 36 x 4, HIGH 56 x 6, MINIMAL none (the hydrant just pops and the sound plays). Jets farther than 55 to 95 m are skipped.
- **Idle cost**: `props.update` returns after one cheap pass when no mover is near and nothing is loose. `props.active` and `props.visualActivity` feed `simulate` and `visibleMotion` in the frame loop, so props never keep the loop awake on their own account. The smoke checks `armed 0, loose 0` after three quiet seconds on all four tiers.

## Tiers

| Tier | Props drawn | Loose bodies | Jets |
|---|---|---|---|
| MINIMAL | lamps and bollards | none: a hit lamp is simply gone | none |
| LOW | + hydrants and bins | 12 | 2 x 20 |
| MEDIUM | + benches and fences | 24 | 4 x 36 |
| HIGH | all | 36 | 6 x 56 |

A kind that a tier does not draw is neither drawn nor breakable there.

## Reset or persist: reset

Smashed props **reset**. They are never written to a save. The reset happens when the tile unloads (`physics.onTileLeave`), on a checkpoint load (`city:quick-load`) and on `props.reset()`. A tile streamed back in shows its street whole again. This keeps saves small and makes the street consistent: the picture, the colliders and the sound always agree, because the same `resetTile` restores the instance, the body and the jet.

## Sound and police

- Sound uses B2's host events. `prop:smash` plays the crash-by-material sample for the prop's surface (metal for lamps, hydrants, bins; wood for benches and fences); lamps and hydrants add the synthesised cues `prop-snap` and `prop-pop`, and a hydrant jet loops `spray` for its life (the nearest 2 jets on HIGH and MEDIUM, 1 on LOW and MINIMAL), fading over the last 4 s. `prop:clatter` plays a quiet bounce when a loose piece lands.
- Property damage is a minor crime: `life.js` listens for `prop:smash` from the player on a `major` prop (lamp, hydrant, bench) and reports `vandalism` (heat 6) through the existing witness check, at most once every 6 s. A bin or a fence does not count. With no witness nothing happens.

## Cost

Uncapped drive on the hardware GPU (RTX 3080 Ti, ANGLE D3D11), seed 1704, 30 s, three alternating pairs of control (HEAD without B8) and candidate (HEAD plus B8 only), medians:

| Tier | Build | Draws | Triangles | Submit p50 / p95 ms | Frame p95 / p99 ms | GPU p95 ms | Frames over 33 ms |
|---|---|---:|---:|---|---|---:|---:|
| HIGH | control | 356 | 503,930 | 7.1 / 9.5 | 16.4 / 31.5 | 8.04 | 16 |
| HIGH | B8 | 359 | 607,654 | 7.1 / 10.0 | 16.1 / 30.8 | 7.94 | 18 |
| MEDIUM | control | 225 | 496,456 | 6.4 / 9.4 | 14.2 / 21.3 | 8.61 | 8 |
| MEDIUM | B8 | 228 | 551,678 | 6.0 / 8.7 | 13.5 / 19.7 | 7.59 | 9 |

The batches add three draws (one per kind). Frame time and GPU time did not move; the spread between single runs (draws 338 to 366 on HIGH for the same build) is larger than the difference. The price is triangles: +10 % on MEDIUM and +20 % on HIGH, because each kind is one `static-instances` batch with `cellSize: Infinity`, so every prop in the city is submitted whether it is on screen or not (about 75,000 triangles with the expanded map at HIGH, after the kit was cut from 144,000 by dropping buried end caps and using 5 to 8 sided cylinders). If the triangle count ever matters, split the batches into cells of a few hundred metres to let the frustum cull them, at the cost of more draws.

Idle: with the player standing still and nothing loose, `armed` and `loose` are 0 and the frame loop is not woken by props (checked on every tier in the smoke).

The bollard compounds add one static body per tile (25 on the core map). On the expanded map they are suspended with their tile.

## Limits

- Fallen pieces do not collide with cars or the player: a car drives through a lying lamp or a bench that came to rest, and a piece in flight can clip through the car. The groups keep debris from catching wheels and from throwing the car around, which was the cost of keeping the car stable and the cost low.
- A lying lamp pole is a drawing, not an obstacle, for the same reason.
- Pedestrians walk through props; only the player and cars knock them.
- Props on the expanded map are placed per block with a fixed seed; the fence rows only appear in the suburbs and the park.

## Test hooks

`window.__opencityTest.props` (with `?test=1`): `stats()`, `list(kind)`, `find(kind, [x, z])`, `state(id)`, `stage(id)` (puts the player's car on the road, aimed at the prop), `stand(id)` (the player on foot, facing it), `jets()` and `reset()`.

`scripts/b8-props-smoke.mjs` drives into each kind with held W/A/D keys on each tier (`--tiers`, `--kinds`, `--physics`), walks into a bin with W + Shift, saves chase-camera screenshots in `test-results/b8-props/<tag>/<tier>/` (before, impact, half a second after, after, settled, jet and night close-ups, bollard side view), and asserts the break, the 20 to 30 s jet, settling to sleep, the bollard stopping the car, the reset, and the idle cost. `tests/props.test.js` covers the extension on both Jolt and cannon.
