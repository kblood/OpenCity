# R7-8b: finishing the anchor migration

Both worlds run from the same anchor names (`city.anchors`, 72 anchors). Smokes take `--world=legacy|real` (or `OPENCITY_WORLD`), read positions through
`scripts/lib/world.mjs` and `__opencityTest.anchor/goto/yard`, and `scripts/world-matrix.mjs` runs a list of smokes in both worlds.

## Gate (`npm run gate`, both worlds, 16/16)

`gate/report.json`. Boot, walk, drive, shop buy, bus, wanted and chase, swim, page errors.
- Shop buy: the real run buys at `downtown:b0_0.0:store`, a real-city shop (legacy: `plaza-row:store`).
- Swim: both worlds reach `mode: swimming` on the `swim-bay` anchor (feet 1.3 m deep, `swam: true`); wading does not count.
- Bus: a real ride. The bus is summoned to the stop (test hook, saves the timetable wait), boarded with F, and the check waits for the bus's own
  departure, needs 40 m while it drives, the player seated within a few metres of it and the camera following, and rides on to the next stop.
  Legacy: departed after 14 s, 72.5 m, next stop reached. Real: departed after 14 s, 214 m, next stop reached. Whole check 90 s / 53 s (was 290 s).
  Screenshots `real-bus-riding.png`, `legacy-bus-riding.png`.
- A failed check no longer strands the player on the bus for the next check.

## b10 (business) in both worlds: pass / pass
- The stick-up never reached `filling` because raising the weapon crossed the clerk for one frame (start then cancel). The start now needs the
  clerk held in the sights for 0.35 s.
- The stick-up is the clerk's decision (`src/game/business/stickup.js`, chances in `STICKUP`, 9 unit tests): once started the clerk complies and the
  bag fills even if the gun is lowered. It ends early only when the robber is knocked out or killed, is arrested, or gets 16 m from the clerk
  (which also gets a police call). Per clerk and robbery number, deterministically: about 80 percent comply (and call the police after the payout),
  14 percent call the police in secret while it happens, 6 percent play hero (one shot at the robber inside 14 m, the stick-up is cancelled).
  Gap: the hero is a single shot with no clerk animation and no fight; the `player:hurt` event is the only combat hook added.
- Real: corner-1 is its own store (`corridor:b0_0.1:store`), no longer in gas-1's building (`corridor:b1_3.2`). The prompt needs the player
  within 2.3 m of queue[0], about 3.5 m inside the door, so the smoke walks to the till. The real world has no business ATM and no drive-thru lane
  (the smoke records both as skipped). Real pumps have no collider, so a shot is tested along its whole line.

## Smoke matrix (legacy / real, current code)

Pass both: b10, gate, b3-melee, c9-radio, combat, r1-player, s1-gunshot, c1-missions, c15-water, c3-emergency, scenario, vehicle-camera, vehicle-model.

Legacy pass, real fail (open): c7-activities (`__opencityTest.activities` is not a function in real), c8-shops and c16-wardrobe (the mission phone is
not at the home-desk anchor in real), c16-animals, t2-parked. Real pass, legacy fail: scratch (not compared with the original).

Fail on legacy at the original `80eaa5c6` as well (not caused by the conversion; same result in real): b5-map (also re-run on the 3080 Ti: the page
loads, it fails at "the car reached the waypoint"), b2-audio, b11-moving-car (timeout), crime (timeout), pedestrian, traffic-occupants, vehicle-crash
(timeout), vehicle-damage, b9-capture, b9-buildings, opencity (body count 125 against 93), w2-weapons (no `dist/weapon-assets`), b4-money, w2-store
(flaky), effective-position (timeout), c2-districts, passthrough (timeout), c14-animals, player-crash.

Not compared with the original: v2-social (fails in both worlds, conversation lingering), t1-transit and b8-props (time out at 330 s), w0-world.
c16-animals failed once on legacy in a farm batch and passed on the rerun (its only change is the world URL parameter).

## city-loop in the real world: passed

`city-loop-real/summary.json` (MEDIUM, 120 s, all 15 rules pass, no anomalies) and `report.html`: the report map draws the real city (site
footprints, block slabs, street rectangles, water holes) instead of the legacy grid.

## Open
- The real fails (c7, c8, c16-wardrobe, c16-animals, t2-parked) and the smokes that were already red on legacy before this lane.
- b9-buildings and c2 depend on legacy site and mission ids and are not anchored; c1 passes in both worlds.
