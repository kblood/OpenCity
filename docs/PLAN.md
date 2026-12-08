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
| P4c ✓ Complete | Blast-spike fixes and city-life edge cases from the T4 report. [Notes](P4C_NOTES.md) · [T4 report](T4_TEST_REPORT.md) | OpenCity | Sol |
| P5 ✓ Complete | Four schema-2 car models (Aster, Vireo, Mote, Halden) in traffic, parking and police; doors, hood and trunk; seat choice; trunk ammo storage. [Implementation and measurements](P5_NOTES.md) | GameSystems + OpenCity | Opus (models) + Sol |
| T0..T4 ✓ | Test pass after each phase | | Luna |

Waves run at most 3 agents in parallel. P0 and P1 are independent (different repos) and run first.

**Active goals and the 30-minute coordinator loop: [GOALS.md](GOALS.md).**

## Roadmap after P5 (planned 2026-12-01, not started)

Built from the playtest feedback on 2026-12-01 and four research documents:
[GTA gap analysis](research/gap_analysis.md) ·
[character interaction](research/character_interaction.md) (car entry/exit/pull-out, pedestrians, melee, mugging) ·
[vehicle destruction](research/vehicle_destruction.md) ·
[audio, economy and driving camera](research/audio_economy_camera.md).
Sizes: S = focused change, M = one system plus integration, L = multi-system or asset work.
Every phase keeps the rules above: four tiers, ~0 idle cost, GameSystems code via sync only, a Luna test pass after it.

### Findings that drive the order

- **Character animation is the main blocker.** Only idle/walk/run/fall exist; the player is hidden while seated and
  carjack victims are knocked out by a hit reaction instead of being pulled out. Entry/exit, carjack, boxing,
  mugging and pedestrian reactions all need one shared action-clip runner with hand/foot targets.
- **Pedestrians don't walk because of four bugs, not missing content:** hidden walkers stop updating but are too
  close to be recycled; only four ambient slots spawn near the player at MEDIUM, all on one sidewalk; no
  destinations; the centerline clamp cancels avoidance while the walk animation keeps playing (sliding).
- **The driving camera ignores the mouse** (`main.js` locks the chase camera to the car heading).
- **Engine smoke already fires as an event** at 38 % engine damage, but nothing listens. Glass, lamps and panels
  show no damage; the glass/bullet-hole work exists only for Godot (BlenderShared) and must be ported.
- **Sound is thin** (a few synthesized weapon cues); the GameSystems `audio` extension (271 samples, tiers) is unused.
- **Missing entirely:** money, mugging, store holdups, melee, lock-on, minimap/GPS, pause map, settings, gamepad,
  day/night, a mission runner, being arrested (busted).

### Phases

| # | Deliverable | Size | Where | Source |
|---|---|---|---|---|
| **P6a** Quick wins (3 parallel agents) | (1) **Done** — mouse orbit camera while driving or riding, timed recenter, look-back kept ([verification](P6A_CAMERA_NOTES.md)). (2) **Done** — vehicle damage zones, staged engine smoke and fire, HUD and checkpoint restore on all four cars ([verification](P6A_DAMAGE_NOTES.md)). (3) **Done** — hidden pedestrian simulation and recycling, distributed sidewalk spawns, destinations, displacement-driven gait and debug counters ([verification](P6A_PEDESTRIAN_NOTES.md)). | M + M + M | OpenCity (+ GameSystems vehicle for 2) | C1 · destruction ph.1 · character ph.1 |
| **P6** Car occupancy animations | Shared action runner and one original pose set; visible seated player; animated normal entry/exit; pulling out the driver **and** front/rear passengers, synced to each car's door clips; all four models and every seat. **Review gate:** you look at the first Aster entry + pull-out before the rest is built. Then P6b: bail out at speed, escape a tipped car, NPC carjacks, police extraction, interrupted actions, save/load mid-action. | L + M | GameSystems + OpenCity | character ph.2–3 |
| **P7** Destructible cars | Blender-generated damage manifests and hit proxies (Vireo first, then all four); per-pane glass (intact → cracked → shattered, bullet holes), breakable lamps, body bullet marks; then automatic bends of doors, hood, bumpers and other panels via per-panel deformation cages, loose panels on spring hinges and short-lived detached parts; scrape marks; tuning on hardware. | L + L + M | GameSystems (assets, runtime) + OpenCity | destruction ph.2–5 |
| **P8** Sound | Shared mixer on the GameSystems `audio` extension and existing cues migrated; engine synth (RPM/load), tyre squeal, crash by material, doors/locks, indicators, horn, siren; then footsteps by surface, punches, bullet impacts/ricochets, city ambience, voices. Radio later. | M + M + L | both | A1–A3 |
| **P9** Living pedestrians | Sidewalk and crossing routes generated from geometry, scheduled destinations, bounded avoidance, crossings that respect signals, cheap animated distant pedestrians, higher density per tier (target 40/24/12/6, to be measured on a real GPU), idle activities (benches, phones, talking). | L | OpenCity (+ helpers in GameSystems) | character ph.4, gap §pedestrians |
| **P10** Melee and better gunplay | Jab/cross, kick, block, dodge, soft lock-on, pistol-whip; stamina and guard break; civilians who fight back or flee and get up again; police melee. Reuses BladeArena's animator timing and fight AI, not its ragdoll. Then headshots, weapon wheel, aiming from a car (drive-by). | L + M | GameSystems + OpenCity | character ph.5 · C3 |
| **P11** Money and robbery | Wallet, bank and ATM, cash HUD, money in saves; hospital fee; ammo shop. Mugging: demand → hand over / flee / fight / report, wallet drop and pickup, witness-based wanted heat. Then store holdups, respray/repair shops, vehicle ownership, arrest and bail. | M + M + L | OpenCity | B1–B3 · character ph.6 |
| **P12** Map, HUD and settings | Minimap, GPS route, police search area, pause map, settings menu (tiers, controls, audio), gamepad, hood/first-person car cameras, day/night. | L | OpenCity | gap analysis · C2 |
| **P13** Missions and saves | Mission runner on the `missions` and `checkpoint` extensions, three original missions, one side activity, save slots, safehouse. | L | OpenCity | gap analysis |

Mugging appears in two documents (R3 owns the confrontation flow, R4 the wallet, transfer and wanted heat);
P11 implements them as one feature. Polishing the animations (character ph.7) runs as a measured pass at the end of P10.

### Decisions (user, 2026-12-01)

1. **Left-hand drive:** late backlog only, a possible future goal, not scheduled. P6 animations are built for
   the current driver side. [BACKLOG_LHD_FLEET.md](BACKLOG_LHD_FLEET.md) stays as a note.
2. **Animation source:** original animations authored by Opus/Astra agents (procedural/keyed poses). No motion
   library.
3. **Voices:** generated offline with local AI voice models — Kokoro (Apache-2.0 weights, preset voices) for
   barks and ambient lines, Chatterbox (MIT, outputs carry a Resemble watermark) for named characters. Original
   scripts only; no cloning of real people without their consent; record model, version, voice, seed and hash per
   clip in the audio manifest; no runtime TTS dependency.
4. **Real GPU is a goal:** new phase **PG** below.

### PG — real GPU measurement and GPU path

Browsers cannot use Vulkan directly. The game already renders on the GPU through WebGL2 (the browser translates
it to Direct3D 11/Vulkan/Metal via ANGLE); only the headless smoke tests used the SwiftShader software renderer.
WebGPU is the browser API that maps onto Vulkan/Direct3D 12/Metal.

1. **Measure on the real GPU (first):** hardware-accelerated Chrome runner for the smoke/soak scenarios,
   GPU timer queries (`EXT_disjoint_timer_query_webgl2`) per pass, CPU marks per system, an in-game perf HUD,
   and a results file per machine. Replace every software-rendered budget in the docs with measured numbers.
   Quest browser numbers via the same HUD when a headset session is available.
2. **Fix what the numbers show** (draw calls, shadows, skinned NPCs, overdraw) before P7/P9 raise the load.
3. **WebGPU experiment (later, opt-in desktop):** three.js `WebGPURenderer` behind `?renderer=webgpu`, keeping
   WebGL2 as the default and for WebXR. Custom shaders (paint, liquid, cloth, glass) need TSL ports, so start
   with the city, cars and characters and compare measured frame times before committing to it.
