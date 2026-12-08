# R7-3 real-size building archetypes: render evidence

Ten real archetypes (gas-station-real, motel-real, parking-garage-real, lockup-row-real, warehouse-real, tower-real, apartment-real,
strip-centre-real, supermarket-real, house-real) rendered through `scripts/r7-3-shots.mjs` (lab: `scripts/r7-3-lab/`, cameras:
`scripts/r7-3-cameras.json`) on the RTX 5090 via `scripts/gpu-run.mjs --lane=r7-3`. Each building has street, detail and overview shots in
HIGH and MINIMAL, day and night, with a figure and a car in frame (120 shots).

- `sheet-<view>-<tier>-<time>.png`: contact sheets of all ten buildings for that view.
- `shots/`: every parking-garage shot plus a night street shot of the gas station, motel, lock-up row, warehouse and house.
- `RUBRIC.md`: the written rubric and the scope notes the blind reviewers scored against (5 items per building, pass bar: every in-scope item >= 4).
- `shots.json`: camera and tier data for the render.

Review history (fresh blind subagent each round): 1 not pass, 2 five items at 3, 3 worse, 4 47/50 at >= 4, 5 all but garage item 5,
6 (focused: garage night decks, motel office door, house mailbox, warehouse/lock-up/gas-station wall-pack pools) every item >= 4.

Disclosures:
- The HIGH overview shots render with `clearFog` (evidence only; the game keeps its fog).
- MINIMAL draws only 56 m (a tier/LOD setting, not this kit), so MINIMAL overviews show fog and fewer far objects.
- The final render here (after the review-6 pass) carries one extra one-line tweak that was not re-reviewed: wall-pack pools are warmer and the
  lock-up pools smaller so they no longer merge into a strip.
- House vegetation is a deliberate placeholder behind `vegetation: false` for the later asset stage (R7-8).
