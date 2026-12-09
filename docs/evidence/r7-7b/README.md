# R7-7b: world systems in ?world=real

Player runs (`scripts/r7-7b-player.mjs`, real keys, chase camera, one farm-class RTX 3080 Ti, 1600x900): HIGH, MEDIUM, LOW and MINIMAL by day (14:00) and night (22:00).
Shots are in `shots/` (`<tier>-<day|night>-<spot>-<step>.jpg`); `player-run1.json` is the full run, `player-night2.json` the night re-shoot of HIGH and MINIMAL after the street-light pools were strengthened (the night shots of HIGH and MINIMAL in `shots/` are from that re-shoot).
Every run: wanted 2 stars set, 2 police units dispatched, no page errors. Fauna planned 14 / 8 / 4 / 0 on HIGH / MEDIUM / LOW / MINIMAL (MINIMAL has no fauna by design).

## A/B perf, one machine (`scripts/r7-7b-bench.mjs`, 12 s sprint on real keys, vsync capped at 60 Hz)

| tier | world | p50 ms | p95 ms | p99 ms | calls | triangles | heap MB |
|---|---|---|---|---|---|---|---|
| HIGH | before (`realWorld=off`) | 16.7 | 33.5 | 116.6 | 175 | 1.40 M | 3514 |
| HIGH | new | 16.7 | 33.4 | 83.4 | 184 | 1.47 M | 3422 |
| MEDIUM | before | 16.7 | 16.8 | 66.7 | 80 | 0.56 M | 3042 |
| MEDIUM | new | 16.7 | 16.8 | 83.4 | 88 | 0.62 M | 3234 |
| LOW | before | 16.7 | 16.8 | 17.0 | 52 | 0.34 M | 3099 |
| LOW | new | 16.7 | 16.8 | 16.8 | 53 | 0.39 M | 3333 |
| MINIMAL | before | 16.7 | 16.8 | 16.8 | 31 | 0.10 M | 2992 |
| MINIMAL | new | 16.7 | 16.8 | 16.8 | 35 | 0.14 M | 2923 |

Cost of the new systems: +3 to +9 draw calls and +4 to +35 % triangles (trees, alleys, edge slabs), frame times unchanged at the vsync cap.

## Gaps
- River, canal, lido and fen are not re-placed (W0 bodies: bay and Mallowmere lake only).
- Alleys are not on the traffic lane graph (walkable and drawn, no cars).
- Street lights are the R7-5 real spacing (34 to 42 m); the baked pools are visible but sparse, and street trees hide the poles at street level.
- The full-screen map (M) was not confirmed open in the shots; the HUD minimap shows the real road polylines.
- Economy, missions, activities and transit stay off in real mode.
- The farm runner hung after writing its report on this lane's player job; runs here used `gpu-run --local`.
