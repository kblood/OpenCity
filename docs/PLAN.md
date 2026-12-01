# OpenCity — plan

An original open-world crime/action sandbox (GTA-like genre: on foot + driving + shooting + wanted level + missions)
built on **GameSystems**. Original city, characters, vehicles and names — nothing copied from any existing game.

## Principles

- **Reuse, don't rewrite.** The game is its own repo (like `ZombieGame`). GameSystems extensions are copied in by
  `tools/sync.mjs` into `src/vendor/extensions/<name>` with `SYNCED.json` (hashes). They are never edited here.
  New *reusable* systems (vehicle dynamics, traffic, wanted level) are built in GameSystems as new extensions,
  additive only; game-specific glue lives in `OpenCity/src/game`.
- **Stack:** three.js 0.170, cannon-es 0.20 (via `GameSystems/extensions/adapters/physics-cannon.js`), Vite, `node --test`,
  headless Chrome smokes (puppeteer-core). Desktop third-person first; WebXR stays possible (opt-in later).
- **Quality tiers everywhere** (HIGH / MEDIUM / LOW / MINIMAL, runtime switchable, distance LOD, ~0 cost when idle),
  per-tier budget numbers (draw calls, tris, bodies, raycasts/frame). Target: Quest-class must stay possible.
- Every step ends green: unit tests + browser smoke + measured numbers in the doc. No headset claim without hardware.

## Systems reused (GameSystems → OpenCity)

| Need | Existing system | Gap to fill |
|---|---|---|
| Lifecycle, events, quality | `host` | — |
| Physics | `host/physics.js` interface, `adapters/physics-cannon.js` | additive: `applyForce`/`applyImpulse`/`raycast` for vehicles |
| Car gameplay core | `vehicle` (drivetrain, fuel/battery, doors/hood/trunk, lights, checkpoint, fuel spill) + Aster sedan GLB (high/low) | rigid-body driving, collisions, damage, seats/enter-exit |
| Player + NPC characters | `avatar`, `character-cc` (CharacterCreator), `character-vrm`, `humanoid`, `npc-animation` | third-person controller + driving/seated pose |
| Firearms | `pistol.js` (GameSystems demo / ZombieGame), Nightfall `src/weapons/*` (state, effects, audio), `gs_weapon_catalog` data | third-person aim, weapon wheel, ammo |
| Hit reactions / damage | `hitreact` (ragdoll), `gore` | car-impact knockdowns |
| NPC brains | `ai` (nav, perception, steering, guard, coordinator) | pedestrians, police, traffic drivers |
| Fire, fuel leaks, explosions | `thermal`, `pools`, `fire-fx`, `smoke`, `supply`, `vehicle_fuel_spill` | car fire → explosion |
| Missions / saving | `missions`, `checkpoint` (incl. `vehicle-scene`) | mission scripts, save slots |
| Audio | `audio` (footsteps, materials) | engine/tire/siren sounds |
| Breakables | `bottles`, `glass` | shop windows, car glass |

## Phases

| # | Deliverable | Where | Model |
|---|---|---|---|
| P0 ✓ Complete | Repo scaffold, sync tool, city block-out (procedural street grid, instanced buildings, sidewalks, lane graph data), cannon world, third-person on-foot player (character-cc + locomotion clips), orbit/follow camera, HUD shell, smoke test. [Implementation and measurements](P0_NOTES.md) | OpenCity | Sol |
| P1 | `extensions/vehicle-dynamics`: rigid-body raycast-suspension car driven by the existing `vehicle` core (its throttle/fuel/battery gates); tire slip model; tiers HIGH (full slip, substeps) → MINIMAL (existing kinematic model for distant/AI cars); collision events + damage/health; seat & door anchors for enter/exit | GameSystems | Sol |
| T0/T1 | Independent test & review of P0 and P1 (edge cases, perf numbers, determinism 30/60/90 FPS) | both | Luna |
| P2 ✓ Complete | Ten Aster sedans, enter/exit, driving and chase camera, vehicle HUD, distance LOD, collision and knock-down events, local checkpoints. [Implementation and measurements](P2_NOTES.md) | OpenCity | Sol |
| P3 ✓ Complete | On-foot aiming and two catalog weapons, pedestrian hearing and hit reactions, fuel leaks and vehicle explosions, health and hospital respawn. [Implementation and measurements](P3_NOTES.md) | OpenCity | Sol |
| P1b | Per-wheel tire damage in `vehicle-dynamics`: shoot/puncture → deflating, flat (lower grip, radius, pull to one side), rim-only; checkpointed; wheel visual sag. Then hook bullet hits on wheels in OpenCity | GameSystems + OpenCity | Sol |
| P4 | Life in the city: `extensions/traffic` (lane-graph AI cars on MINIMAL tier, promoted to LOW/MEDIUM near the player) **driven by visible NPC drivers (character-cc seated) and passengers**; carjacking: F on an occupied car → open door, pull driver out (hitreact knock-down), NPC flees or fights back, locked-door break-in for parked cars; NPC reactions to being shot at while driving (swerve, flee, abandon car); pedestrians (ai + character-cc LOD), `extensions/wanted` (heat stars, police response, escape) | GameSystems + OpenCity | Sol |
| P5 | Missions + saving (missions/checkpoint), minimap, phone/menu, first 3 missions | OpenCity | Sol |
| T2..T5 | Test pass after each phase | | Luna |

Waves run at most 3 agents in parallel. P0 and P1 are independent (different repos) and run first.
