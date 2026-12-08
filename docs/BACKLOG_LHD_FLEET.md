# Backlog: left-hand-drive fleet

Status: **planned, not scheduled** (decided 2026-12-01: city drives on the right; fix later).

## Problem

OpenCity traffic already drives on the right (`src/game/city/lane-graph.js`), but every car
(Aster, Vireo, Mote, Halden) seats the driver and places the steering wheel on the physical
**right** — a right-hand-drive (UK-style) fleet. Cause: the model convention labels the −X
side "left" while −X is physically right in the +Z-forward / +Y-up frame. Measured in P5
(`docs/P5_NOTES.md`, "Side convention"): driver seat local X ≈ −0.36…−0.43 m on all four models.

## Chosen approach (option 1: relocate the driver, keep labels)

Move the driving position to the physical-left (+X) front seat. Doors, wheels, tyres, lamps
and damage zones stay physically where they are with their current labels, so physics, tyre
and damage code is untouched. Trade-off: the driver's door keeps the internal label
`door_fr`/"right"; this is documented, invisible to players.

Rejected for now (option 2): swap every left/right label and the lateral signs in
`extensions/vehicle/physics.js` and `extensions/vehicle-dynamics/{solver,tires}.js`, then
migrate door/wheel/damage indices in saves. Correct naming, but multi-day and touches proven
physics for no player-visible gain. Revisit only if the vehicle naming is reworked anyway.

## Work (one Sol task in GameSystems, then a short Luna check)

All in the GameSystems worktree `temp/gs-vehicle-dynamics` (branch `feature/vehicle-dynamics`),
then copied to the main checkout and synced into OpenCity as before.

1. **Generators** — `scripts/car_{aster,vireo_coupe,mote_hatch,halden_suv}.py`: mirror the
   steering wheel, column, instrument cluster, centre-screen orientation, pedals, gear
   lever/handbrake bias and driver-side stalks to the +X front seat. Keep body/door geometry.
2. **Seat data** — in each `<id>.seats.json` and `Seat_*` markers: make the +X front seat the
   driver seat (role/ID), entry and exit via its own door; the −X seat becomes front
   passenger. For 2-door cars (Vireo, Mote) re-check the `requiresFrontSeatFolded` rear-seat
   assignments so each rear seat folds the correct front seat.
3. **Regenerate** all GLBs (3 LODs each, ~2–3 min per car headless) and sidecars; keep within
   the LOD budgets; re-run `webxr-demo/tests/vehicle-models.test.js`.
4. **Runtime** — find any code that assumes the driver uses `door_fl` / seat 0 / −X
   (vehicle extension seats, NPC driver placement, carjack pull-out side, player ejection,
   camera driver offset, HUD) and make it read the driver seat from data instead.
5. **Saves** — schema-1 Aster saves and P5 saves store occupied seat; migrate the driver seat
   index on load (version the Aster definition) so old quick-saves keep the player driving.
6. **Spec/docs** — add a "Side labels" note to `docs/vehicle_model_spec.md`: labels are
   historical (−X = "left"), driving position is +X (physical left), LHD.
7. **OpenCity** — re-sync; verify NPC drivers, carjacking (pull-out from the driver door),
   police officers exiting, tyre damage labels and quick-save/load for all four models; run
   sync check, `node --test`, build, `npm run test:browser`.

**Luna check afterwards:** enter/exit and carjack on all four models, 2-door rear-seat fold
rule, old-save load, NPC drivers visibly on the left in traffic.

Estimate: about half a day of agent time; low risk because the physics is unchanged.
