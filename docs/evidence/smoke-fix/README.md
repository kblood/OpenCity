# SMOKE-FIX: lane merge and smoke matrix

Six fix lanes (`lane/smokefix-{veh,econ,world,people,missions,real}`) were merged into `lane/smokefix`, then into master as
**a0d57ff2** (tree identical to `lane/smokefix` 06aa7deb, which also merges master 9e43a27b).

## Checks on the merged tree

- Unit suite: **828/828** (`node --test --test-concurrency=3`). One earlier full run failed `tests/slot-batch.test.js` "the hold cap
  skips the phases that would run past it" (a 2.4 s timing test, file untouched by these lanes); it passes alone and in the rerun.
- `npx vite build`: ok. `npm run sync -- --check`: 0 problems (GameSystems c48c30f).
- Farm gate (`gate-smoke.mjs --world=both`, job on DESKTOP-N09QOSU / RTX 5090): **legacy 9/9, real 9/9** (boot, walk, drive, shop buy,
  bus, wanted and chase, swim, memory, no page errors).

## Merge conflicts and fix-ups

- Lane merges (earlier pass): legacy hash baselines re-pinned for the merged lanes (emergency-site kerb slots, safehouse anchors, moved
  plaza ATMs; 5ccc202d); vendor lock at GameSystems c48c30f (4e0d5518); b5 rebinds to 8 because 7 is V1's Talk key (9d30277c);
  `scripts/restore-vendor.mjs` for runners without the VENDOR_DIRS fix (554abefb); opencity smoke counts the real world's stunt ramps
  (c7ec4382); the flat-tyre check scales with the tyre (c12fa3da); the crossing check reads only the walk fields (800495e1).
- Master merge (06aa7deb): `scripts/gpu-farm/core.mjs` keeps `VENDOR_DIRS` and master's `UNITY_EDITOR_CAP_MS`; `runner.mjs` imports
  both vendor-dirs and unity-build; `driving-smoke.mjs` keeps the street-parked pool-car count and the wall run's `runFrom`, with
  master's `car-wall-impact.png` name (AST-0 removed the Aster).

## Smoke matrix

"Before" is each lane's own baseline from its report (origin/master a400de7d for world; r7/8b for real; the lane start for the others).
"After" is the merged tree 06aa7deb on the farm (RTX 5090, world-matrix `--timeout=420`, 600 for crime and c1/c3), one job at a time.

SMOKE_TABLE

## Still red, and why

STILL_RED

## Not covered here

- `lane/smokefix-veh` (passthrough, player-crash, vehicle-crash, b11 moving-car) and `lane/smokefix-econ` (b4-money, b9-buildings,
  b9-capture) were merged, but their lanes had not reported results ("waiting for the farm"), so they claim no fixed smoke and were not
  rerun here.
- The full single-browser `opencity-smoke` (all segments in one tab) still fails at about 3 fps late in the run (world lane); GOALS.md
  runs it per segment, which is what the matrix shows.

Logs and renders were moved out of the worktree after each job (merge-step scratchpad `sfm/results/<job>`).
