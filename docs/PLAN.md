# OpenCity — plan

An original open-world crime/action sandbox (GTA-like genre: on foot + driving + shooting + wanted level + missions)
built on **GameSystems**. Original city, characters, vehicles and names — nothing copied from any existing game.

## Principles

- **Reuse, don't rewrite.** The game is its own repo (like `ZombieGame`). GameSystems extensions are copied in by
  `tools/sync.mjs` into `src/vendor/extensions/<name>` with `SYNCED.json` (hashes). They are never edited here.
  Reusable systems follow the GameSystems extension contract. P4 keeps traffic, wanted, population and
  scheduling under `OpenCity/src/systems` for later promotion. Game-specific glue lives in `OpenCity/src/game`.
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
| P1b ✓ Complete | Per-wheel tire damage, pressure loss and rim wear, wheel sag, saved tire condition, pistol and rifle tire hits, and civilian and police stop reactions. [Integration and verification](P4B_NOTES.md) | GameSystems + OpenCity | Sol |
| P4 ✓ Complete | City traffic with visible seated drivers and passengers, carjacking and break-ins, sidewalk crowds and panic, wanted stars and police response. Shared simulation scheduler, spatial hash and path queue. [Implementation and measurements](P4_NOTES.md) | OpenCity | Sol |
| P4b ✓ Complete | T2 and T2B follow-up covering blocked exits, unsafe entry, vehicle recovery, seated death, explosion chains and combat budgets. [Scenario API](TEST_SCENARIOS.md) and [verification](P4B_NOTES.md) | OpenCity | Sol |
| P5 | Missions + saving (missions/checkpoint), minimap, phone/menu, first 3 missions | OpenCity | Sol |
| T2..T5 | Test pass after each phase | | Luna |

Waves run at most 3 agents in parallel. P0 and P1 are independent (different repos) and run first.
