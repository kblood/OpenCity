# C16 city animals: pigeons, gulls, walked dogs and perched cats

> Briefed as C16. The GOALS row is **C14-2** (milestone 0.3 item C14), because the Wave C rows C14 and C16 are taken.
> It builds on the C14 cats-and-dogs lane (GOALS row C14-1, [C14_ANIMALS_NOTES.md](C14_ANIMALS_NOTES.md)). C14 never
> reached master, so this lane merged it first (c53cccd) and builds on top. Milestone 0.3 (city life).

The city now has cheap, believable animals:

- **Pigeons** forage on the downtown plaza, on some downtown sidewalks and round the park paths and pond. They walk with
  a head-bob, peck, idle, and step aside from walkers. They scatter when someone runs at them, when a car passes close
  at speed, or at a gunshot, explosion or crash within earshot. Then they wheel over open ground and land again.
- **Gulls** perch on Brindle Quay's container tops and crane beam, loaf at the park pond, and soar on wide circles with
  long glides.
- **Dogs** are walked on a leash by some pedestrians (a sagging leash line from hand to collar). A few strays stay in
  the suburbs and the park (C14 zones). They bark and back off or bolt at gunfire. A shot dog yelps a warning and runs
  away unharmed; a walked dog cowers behind its walker.
- **Cats** sit on a few Alderbank garden walls and doorsteps. They jump down and bolt when approached fast, then come
  back and hop up again once calm.

## Architecture

| Layer | Where | What it does |
|---|---|---|
| Bird flocks | GameSystems `extensions/fauna/flock.js` (5899e4f) | Pure. Per-flock decisions (where to circle and land) and per-bird routine and pose. Flight-initiation distances follow urban field studies; birds fly over the host's `floor(x, z)` height field |
| Harmless hits, perches | GameSystems `extensions/fauna/core.js` (5899e4f, 61826ed) | `hit(id, { harm: false })`: warn and bolt, no knock-down. `spawn({ perch: { y } })`: rest on a raised spot, jump down to bolt, hop back up |
| Bird and leash drawing | GameSystems `extensions/fauna-view` (5899e4f, 89ada7b, b4cc766) | three injected, no import. `createBirdRenderer`: one InstancedMesh per species and level (near 260 triangles, far 96), with wings, fold, head and legs posed in the vertex shader from one instanced vec4. One program for all species (`customProgramCacheKey`), plus depth and distance variants for shadows. Vertex colours are converted sRGB to linear. `createLeashLines`: every leash in one draw, a flat four-sided strap that sags with slack (`style: 'line'` keeps one-pixel lines) |
| City sites | `src/game/animals/sites.js` | Pure. `cityBirdSites`, `cityFloor` (roofs, containers, crane, tree crowns), `catPerches` (wall tops, doorsteps), `planFlocks` (nearest sites within the budget), `walksDog`, `leashHand`, `C16_TIERS` |
| Bird glue | `src/game/animals/birds.js` | Streams flocks round the player (new and removed flocks only where nobody sees them), feeds them the player, walkers within 30 m and moving cars, and draws them |
| Pets glue | `src/game/animals/index.js` (C14 plus C16) | Walked dogs on pedestrians (only walkers the crowd draws; the dog hides with its walker), perched cats, the C16 pet budgets, the scare wiring, and leash lines in the render pass. MEDIUM pets cast no shadows (C16 change to C14's tier: a skinned pet in each shadow cascade cost more than it showed) |

### Tier budgets

| Tier | Birds | Pets (cats and dogs live) | Of which walked / perched | Bird draw / far level | Bird shadows |
|---|---|---|---|---|---|
| MINIMAL | 20 | 0 (no cat or dog model is loaded) | 0 / 0 | 60 m / 16 m | no |
| LOW | 30 | 4 | 1 / 1 | 70 m / 20 m | no |
| MEDIUM | 44 | 8 | 3 / 2 | 85 m / 26 m | no |
| HIGH | 60 | 12 | 4 / 3 | 100 m / 32 m | near level casts |

The bird budgets are GameSystems `BIRD_BUDGETS`. The far level is the 96-triangle bird: an instanced low-poly mesh,
not creature-kit. creature-kit has no birds, and a skinned bird per pigeon would cost a draw each. Cats and dogs keep
C14's three creature-kit LODs.

### Scare wiring

| Event | Birds | Cats and dogs |
|---|---|---|
| The player running (pace in `setPeople`) | flush within the flight-initiation distance (pigeon 1.2 m + 1.3 m per m/s) | C14 approach reading (back off, bolt) |
| Walkers (pedestrians within 30 m) | step aside; a runner flushes them | — |
| Cars (`traffic`, `player-car` in the spatial index) | a car close at speed flushes them | flee; struck: knocked down (C14) |
| `combat:shot` (the player) | gunshot noise (pigeons 70 m, gulls 90 m); a loud noise startles the whole flock at once (0.03–0.33 s), not the walking cascade | noise; a hit dog or cat bolts unharmed (`harm: false`) |
| `npc:gunfire` (pedestrians, guards, police) | gunshot noise | noise |
| `combat:explosion` | explosion noise | noise; knocked down within 0.7 × radius (C14) |
| `vehicle:impact` over 4 m/s | crash noise | noise |

## Verification

Unit tests: `tests/animals-c16.test.js` (sites, floor, cat perches, tier budgets, a plaza flock on the real city, walkers and
the leash hand, a harmless shot) and C14's `tests/animals.test.js`, 20 in all; GameSystems `fauna-flock` and core tests, 28. The full
OpenCity suite (421) passes after the merge with master.

**Player smoke** (`scripts/c16-animals-smoke.mjs --player --evidence`, farm, RTX 3080 Ti, real keys): on every tier the plaza
pigeons scatter from a sprint (Shift+W) before the player reaches them and land again; no shader program links while birds
flush, fly and land; a pistol shot (1, right mouse, left click) puts the flock in the air within a second and the dog near by
flees or backs off; the bird budget holds. LOW, MEDIUM and HIGH: a pedestrian walks a dog on a drawn leash (within 1.9 m of the
walker), and a cat on an Alderbank garden wall bolts when the player runs at it. MINIMAL: birds only, no cat or dog model loads.
All checks pass (LOW's leash check was rerun after the smoke learned to sample the leash count over a few frames and to frame
the shot clear of traffic).

Fixed-camera shots, looked at by hand and by a blind reviewer (most rated 4–5 of 5; the reshoot it asked for, LOW's leash seen
through a shop window, is redone): [docs/evidence/c16](evidence/c16), per tier `-01-plaza-pigeons`, `-02-pigeons-close`,
`-04-scatter`, `-06-shot-flee`, `-07-leashed-dog`, `-08-cat-wall`, `-09-cat-bolts`.

**Cost.** In node, the flocks' tick and pose update costs 0.05 ms a frame for MINIMAL's 18 birds and 0.10 ms for HIGH's 60 (after
the floor height field became a lazily rasterised 0.5 m grid per block; it was 0.35 ms with box tests per query). A CPU profile of
the fixed plaza view (`--bench --profile`) shows no bird function among the top 25 on MINIMAL; on MEDIUM, the skinned pets'
draws (in every shadow cascade) were the visible cost, so MEDIUM pets no longer cast shadows.

**Frame time, animals off (`?animals=off`) and on** (`--bench --rounds=3`, uncapped Chrome on the farm's RTX 5090,
DESKTOP-N09QOSU, one browser, off and on alternating; the median of the rounds' mean frame times in ms). *View* is a fixed camera
over the plaza with the flocks foraging in view; *walk* is 10 s of real W.

| Tier | View off | View on | Δ | Walk off | Walk on | Δ | Off rounds' spread (view) |
|---|---|---|---|---|---|---|---|
| MINIMAL (18 birds) | 0.976 | 1.037 | +0.06 | 0.885 | 0.926 | +0.04 | 0.02 |
| LOW (30 birds, 1–3 pets) | 1.025 | 1.088 | +0.06 | 0.933 | 1.020 | +0.09 | 0.02 |
| MEDIUM (42 birds, 3 pets) | 2.319 | 2.376 | +0.06 | 1.898 | 1.853 | −0.05 | 0.07 |
| HIGH (60 birds, 8 pets) | 2.797 | 2.442 | −0.36 | 2.694 | 2.309 | −0.39 | 0.04 |

MEDIUM is within noise (+0.06 ms on the view against a 0.07 ms spread between off rounds; the walk is faster on). HIGH's "on"
rounds drew fewer calls than its "off" rounds (325–343 against 337–371: the crowd and traffic differ between page loads), so
its negative delta is scene variance, not a saving; HIGH has two "on" rounds, because the run reached the lock's 14.5 min hold
limit before the third. Earlier benches on this PC's RTX 3080 Ti were unusable: other lanes shared the GPU (MEDIUM with
animals off spread from 34 to 45 ms between rounds).


## What's left

- Gulls over real water when C15 water lands: a shoreline perch line and a swim/float mode.
- Sparrows, squirrels and rats have fauna rules but no models.
- Pigeons do not perch on ledges, roofs or lamp posts (ground and air only). Gulls do perch.
- A walked dog's walker does not react to the dog (no stopping while it sniffs); the dog adapts to the walker.
