# A3 crash views: handoff (A3f lane, Sonnet)

The lane was paused at the coordinator's request while the A3e lane researches a possible rebuild of the car, damage and scratch systems. Everything verified is pushed: GameSystems `f5ec628` (on `origin/main`), OpenCity `642d8bd` and `cb9ace1` (master). Nothing is in progress and no branch is needed.

## Done

- **Corner crumple** (GameSystems `extensions/vehicle-damage/crumple.js`, `cornerNormal`). A physics contact reports one box face's normal, so a hit near a box corner slid along the other face and read as a folded wing. A contact within 22% of the car size of both faces now turns its normal towards the diagonal, with up to 60% more depth at the corner (`curve.cornerZone`, `curve.cornerGain`). Mid-face, lengthwise-flank and from-above hits are untouched. The vertex-cap fit loop now keeps the best fit and grows the radius back when the first fit is under 70% of the cap. Three unit tests in `webxr-demo/tests/vehicle-crumple-curve.test.js` and a "Corners" paragraph in `docs/vehicle_damage.md`.
- **Car-following test camera**: `__opencityTest.followCar(id, eye, at)` (eye and at in the car's own frame). `scripts/player-crash-smoke.mjs` takes six views per car (`quarterViews`, `--quarters=off` skips them). A rolling target is photographed 500 ms after the hit, a still one after the cars separate.
- **Verified with real keys on the hardware GPU** (tables and paths in [P6A_DAMAGE_NOTES.md#a3f](P6A_DAMAGE_NOTES.md#a3f--corner-hits-and-the-struck-highway-tail)):
  - Corner hit: HIGH, MEDIUM, LOW, MINIMAL on Jolt, plus MEDIUM on Cannon.
  - Highway tail hit: MEDIUM, LOW, MINIMAL on Jolt, plus MEDIUM on Cannon.
  - HIGH tail: the parked rear case (`--cases=rear`, `a3f-rear-high`; 41 km/h, 0.35 m).
  - 255 OpenCity tests pass, the isolated production build passes.
- The tail reads at 5 m: lamp bar gone, the deck folded, the cabin exposed. The corner reads from the chase camera and the 3/4 views: wing, wheel arch and bumper corner folded together.

## Not done or not clean

- The highway smoke on HIGH cannot be set up: the player's car at 100 km/h hits other traffic before the lead car, or the lead car despawns (`a3f-hw-high` failed twice, and `a3f-traffic-high` missed the target). It is a setup limit, not a damage fault. The city and parked rear cases cover HIGH.
- A MINIMAL highway run once failed on setup (`Cannot read properties of undefined (reading 'linear')`, an unseated player car), then passed on a retry.
- The Halden SUV's corner dent shrinks to a modest pocket (radius about 0.30 m): the fit loop's overshoot against its dense mesh. The Aster, Vireo and Mote read clearly.
- `npm run build` in the shared checkout was not run: other lanes' work in progress broke its boot (weather, `Precipitation needs THREE...`). The build and `node --test` ran in a worktree (`temp/oc-a3f`) against the same sources.
- The Cannon backend was only run on MEDIUM, not on every tier.

## What I learned about the pipeline

- **One plane crush limits shapes.** `crumple.js` pushes every vertex in front of a plane (a falloff of `(1-t²)²`, plus a tier wrinkle) back along the contact normal. It is cheap and model-agnostic, but every dent is a smooth dish. It reads well on large flat panels (door, nose, tail) and poorly on rounded wings, where a corner needs the diagonal trick above. There is no real fold line, no inward-folding panel and no per-part behaviour. A rebuild that wants crumple zones, creases or part detachment would have to give the mesh structure (panels as separate meshes with fold hinges), which the generated cars do not have today.
- **Contacts are box contacts.** The physics reports the collision box's face and point, 5–10 cm outside the visual skin, and one normal. The deformer snaps the point onto the pristine skin (`onSurface`). Any rebuild should either use real mesh contacts or keep this snap, otherwise dents come out shallow.
- **Energy-based depth works**: `0.052·(Δv−0.8)` m, flank 1.5× softer, footprint 1.5× wider horizontally. A 40 km/h hit gives 0.3–0.5 m on every tier.
- **The tier vertex caps (14000, 9000, 5000, 3000) drive the look.** The fit loop shrinks the radius until the gather fits the cap, so a dense model (the Halden) loses footprint, and a MINIMAL car gets a smaller dent than a HIGH car for the same hit. A model-agnostic system should budget by work per frame, not only by vertices per dent.
- **Dents are a time-sliced job** (A7e). A rolling struck car keeps moving while its dent job runs, so the photo window is short; the follow camera avoids the problem.
- **Scratches (A3d, A3e)** still draw as blotchy white patches on crushed paint in these captures (visible on the coupe wing at every tier). That is the look A3e is reworking; I did not touch it. The scratch strokes are projected from the vehicle damage record onto an object-space mask and survive the dents, but they are not bent with the dent (they sit in the pristine position).
- **Verification gotchas**: the touching cars hide each other for the first seconds, so quarter views must wait until the cars separate or use the follow camera. A lane's uncommitted work often breaks the shared checkout's boot; build in an isolated worktree with a private `OPENCITY_CRASH_DIST`. `t3_background_wait` does not block; use an until-loop on the log.

## Where things are

- Captures: `C:\Devstuff\GameDev\temp\oc-a3f\test-results\player-crash\a3f-*` (not committed). The worktree has a detached HEAD at `2c5a882` with copies of the smoke script and `scenarios.js`, and a built dist at `test-results/dist-a3f`. Safe to delete (no junctions).
- GameSystems worktrees: `temp/gs-a3-corner` (branch `feature/a3-corner`, already merged), `temp/gs-main` (main).
