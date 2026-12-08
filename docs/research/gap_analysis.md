# OpenCity gap analysis: genre features vs current build

Date: 2026-12-01. Baseline: `3202fa4` (P5 vehicle fleet + LHD backlog note). Planning document only; no code changed.

This compares what open-world crime/action games treat as genre-defining (GTA III → GTA V/Online, Saints Row 2–4,
Sleeping Dogs, Watch Dogs 1–2, Mafia I–III) with what OpenCity has today. It names reusable systems in GameSystems,
BladeArena and BlenderShared. Genre references describe **mechanics only**. OpenCity must not copy names, characters,
map, missions, music, UI art or branding from those games. Where a genre game uses a famous branded place (a respray
shop, a gun store chain), this document uses a generic name.

Sources read: `README.md`, `docs/PLAN.md`, `docs/P0…P5_NOTES.md`, `docs/T4_TEST_REPORT.md`, `docs/BACKLOG_LHD_FLEET.md`,
`docs/research/*`, `src/**` (outside `vendor`), GameSystems `extensions/*` and `docs/*`, BladeArena `README.md` and
`src/{sim,ai}`, BlenderShared `README.md`, `export/`, `audio/`, `gameplay/glass`, CharacterCreator
`docs/ANIMATION_CLIPS.md`.

## Legend

| Field | Values |
|---|---|
| Status | **Done**: works and is browser-tested. **Partial**: a cut-down or invisible version exists. **Missing**: nothing in `src/`. |
| Priority | **P0**: needed for a convincing vertical slice. **P1**: expected by genre players soon after. **P2**: depth and polish. **Later**: large scope or blocked on content or hardware. |
| Size | **S**: ≤ 1 agent-day. **M**: 2–4 days. **L**: 1–2 weeks. **XL**: multi-phase. |
| Tier rule | Every new system declares HIGH / MEDIUM / LOW / MINIMAL budgets. It costs about zero when idle, switches at runtime through the existing `host` quality event, and uses distance LOD. The tier notes in each table give the proposed budget. |

## 1. Executive summary

OpenCity's simulation core is strong for this stage. It has rigid-body cars with tire damage, fuel leaks and explosion
chains, IDM/MOBIL traffic with signals, witness-gated wanted levels with roadblocks, a scheduler with tiered rates,
checkpointed saves and four car models. What the user noticed is mostly the **presentation and interaction layer** on
top of that core. Those features are what make the genre feel alive:

1. **Character animation coverage is the biggest single gap.** The only clips are idle, walk, run and fall (`src/game/player.js:70`).
   They are procedural CharacterCreator clips, with no artist-made library. The player is hidden while seated
   (`player.js:208`). Carjacks teleport the victim out with a hit reaction (`src/systems/traffic/carjack.js`). There
   are no punch, door-reach, sit, pull-out, hands-up or cower clips. Melee, robbery, car entry and lively
   pedestrians all depend on a small **procedural action-clip library** plus IK. It should be built once and reused.
2. **The driving camera ignores the mouse.** `main.js:159` passes `vehicles.heading` and a fixed 0.19 rad pitch to the chase
   camera, so the mouse deltas that `input.js:77` still collects go unused. `input.js:59` also disables mouse buttons while driving. This is a small fix.
3. **Cars barely show damage.** Health, zones and engine damage exist in `vehicle-dynamics`. The
   `vehicle:engine-smoke` event fires at 38% engine damage, but OpenCity never listens to it. Smoke only appears with fire. Lamps,
   glass and panels have no visible damage, and glass hits only play a sound (`P3_NOTES.md` known gaps).
4. **The soundscape is thin.** It is a 20-entry Web Audio synth for weapons (`src/game/combat/audio.js:120`), with no engine,
   tire, crash, door, ambience or voice sounds. Pedestrian footsteps are disabled (`pedestrians.js:115`). The GameSystems
   `audio` extension already has a tiered voice pool, material contact sounds and 271 samples, but it is not synced.
5. **Pedestrians are sparse and glide.** There are 8/6/4/2 live pedestrians per tier. Animated CharacterCreator characters
   are limited to 24/18/13/9 m (`combat/quality.js`). Beyond that a single static proxy mesh slides along the sidewalk.
   Ambient updates run at 8–24 Hz. To a player this reads as "NPCs don't walk". There are no ambient scenarios such as
   benches, phones, chatting or smoking.
6. **There is no economy and no melee.** The code contains no money, cash, robbery, melee, fists or lock-on.
7. **The genre HUD is missing.** The minimap is a CSS placeholder (`style.css:19`). There is no GPS, pause map, settings menu,
   gamepad support, day/night cycle, weather or mission framework beyond the single-objective `missions` extension.

The recommended order (Section 16) starts with the user's list. First comes the cheap driving camera fix, then the shared
animation and car-occupancy work, then visible car damage and the audio pass, both of which can lean on existing events. Living
pedestrians, fists, robbery and money follow, and HUD/navigation and missions close the slice.

## 2. Baseline snapshot (what exists)

| Area | Status | Evidence |
|---|---|---|
| Procedural 6×6 city, instanced buildings, lane graph, tiers | Done | `src/game/city/generate.js`, `view.js`, `P0_NOTES.md` |
| Third-person on-foot (walk/run/jump), camera collision | Done | `src/game/player.js`, `src/game/camera.js` |
| Rigid-body cars, 4 models, LOD0–2, doors/hood/trunk, cargo | Done | `src/game/vehicles/*`, `P5_NOTES.md` |
| Enter/exit/passenger seat, blocked-exit handling, rollover recovery | Done (no animation) | `vehicles/interaction.js`, `P4B_NOTES.md` |
| Carjack driver (+ passenger flee), timed break-in | Done (no animation) | `src/systems/traffic/carjack.js`, `life.js:227` |
| Pistol + carbine, aim, recoil, reload, ammo pickups, trunk ammo | Done | `src/game/combat/*`, `P3_NOTES.md` |
| Tire shots, fuel leak → fire → explosion chain | Done | `vehicle-fire.js`, `P4C_NOTES.md` |
| Hit reactions, ragdolls (tier-capped), blood, decals | Done | `combat/pedestrians.js`, `hitreact`, `gore` |
| Traffic (IDM/MOBIL, signals, A*, recovery), occupants | Done | `src/systems/traffic/*`, `T4_TEST_REPORT.md` |
| Sidewalk population, crossing, panic, witnesses | Partial (sparse) | `src/systems/population`, `life.js` |
| Wanted 0–5, police cars/officers/roadblocks, search, decay | Done (no busted, no air units) | `src/systems/wanted/index.js` |
| Health/armor, hospital respawn | Done | `combat/state.js` |
| One local quick-save per seed | Partial | `vehicles/checkpoint.js` (localStorage) |
| HUD: health, armor, weapon, ammo, wanted, car HUD | Partial | `index.html` ids |

## 3. Cross-cutting enabler: action animation library

Most of the user's list needs authored motion. The project's animation stack is **procedural and body-adaptive**.
CharacterCreator `web/animation/clips.js` provides idle variants, walk, run, walk_back, strafe, jump, fall and land.
GameSystems `avatar/npc-animation.js` adds NPC states (idle, alert, attack, reload, hurt, dead) plus limp and crawl gaits and
two-bone IK. BladeArena `src/sim/animator.js` has a pure-kinematics melee pose source with guards, blocks and staggers.
There are no mocap or FBX libraries. This is a strength for cost and body adaptation. It also means every new action is a coded clip.

**Recommendation:** add a GameSystems-owned `actions` clip set in CharacterCreator's clip format (canonical joints,
root delta, events). It should hold one-shot clips with **IK targets supplied at runtime**, such as a door-handle point,
seat point or opponent chest. A small set covers the user's list.

| Clip family | Clips | Used by |
|---|---|---|
| Vehicle | `reach_handle`, `open_door_pull`, `sit_in` (L/R), `sit_idle_drive` (hands IK on wheel), `sit_idle_passenger`, `get_out` (L/R), `shuffle_across`, `bail_roll`, `smash_window`, `hotwire` | Entry/exit, carjack, break-in |
| Carjack pair | `jack_grab` (attacker) ↔ `jacked_pulled` (victim, root driven by attacker's hand anchor), `jacked_stumble`, `jacked_fall` → hitreact | Driver and passenger pull-outs |
| Melee | `guard_stance`, `jab`, `cross`, `hook`, `uppercut`, `kick`, `block`, `dodge`, `stagger_light/heavy`, `knockdown` → `get_up` | Boxing, NPC fight-back, police takedown |
| Social | `hands_up`, `cower`, `flee_scream` (arm flail overlay), `phone_call`, `phone_film`, `smoke`, `sit_bench`, `lean_wall`, `chat_gesture`, `point`, `insult` | Robbery, reactions, ambient scenarios |
| Item | `pickup_ground`, `hand_over` (cash), `throw_overarm`, `holster/draw` | Pickups, mugging, throwables |

Tier cost: clip sampling is CPU-only. HIGH samples at render rate within 24 m. MEDIUM uses 30 Hz within 18 m.
LOW uses 15 Hz and skips finger and IK refinement. MINIMAL uses 8 Hz and only the root plus one pose per state.
Beyond the animated band, pedestrians need a cheap animated far LOD, not a static proxy (Section 8).

Size: **L** for the first 25 clips plus the pair-sync helper. This is the critical path for Phases P6, P9 and P10.

---

## 4. On-foot movement & animation

Genre reference:
- GTA IV/V use Euphoria-style procedural balance with stumbles, grabbing ledges and protective arms when falling. Saints Row and
  Sleeping Dogs use canned clips with parkour vaults. All have walk/jog/sprint, a stamina-limited sprint, crouch/stealth,
  climb/vault (V: jump at a fence → climb), swim, ladders and context actions such as sitting on benches.
- Locomotion starts and stops with turn-in-place and pivots, with no foot sliding. Strafe while aiming. Wall-bump reactions.

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Walk/run/sprint/jump/fall | Done: `player.js:70` | CharacterCreator clips | — | — | — |
| Land clip / jump one-shot | Missing: uses `fall` loop; CC already has `jump`/`land` | CharacterCreator `jump`, `land` | P1 | S | all tiers |
| Strafe/backpedal while aiming | Missing: aim uses run/walk forward clips | CC `strafe_left/right`, `walk_back` | P0 | S | blend on HIGH/MED; nearest clip on LOW/MIN |
| Turn-in-place, start/stop | Missing | procedural pivot overlay | P2 | M | HIGH only |
| Crouch / stealth walk | Missing | new clip | P2 | S | — |
| Vault/climb low walls | Missing | new clip + ledge ray | P2 | M | 1 ray on input only |
| Stamina (sprint limit) | Missing | — | P2 | S | — |
| Stumble / protective fall (active-ragdoll feel) | Partial: hitreact ragdoll on hits/knock-down | `hitreact`, BladeArena active-ragdoll states (Rapier → port to cannon or keep kinematic) | P1 | M | ragdoll caps already 3/2/1/0 |
| Swim / water | Missing (no water) | — | Later | L | — |
| Context actions (sit, lean) | Missing | Section 3 social clips | P2 | S | — |

## 5. Camera

Genre reference:
- GTA V on-foot uses an orbit camera with shoulder swap and a first-person option. While driving it uses a **mouse free-look orbit
  that auto-recentres** behind the car after about 1–2 s without input at speed, look-behind, hood/bumper/cockpit
  cams and a cinematic camera. The aim camera tightens FOV. Recoil adds camera shake. Collision handling avoids clipping.
- Drive-by: free-look picks the side, so the player can aim out of the window with a one-handed weapon.

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| On-foot orbit + collision + aim zoom | Done: `camera.js` | — | — | — | 1 sweep/frame on change |
| **Mouse orbit while driving + auto-recentre** | Missing: `main.js:159` uses `vehicles.heading` and pitch 0.19, so mouse deltas (`input.js:77`) are unused; buttons are off while driving (`input.js:59`) | existing `createFollowCamera` already takes yaw/pitch | **P0** | **S** | free; recentre spring 1.2 s |
| Look-behind | Done: C key | — | — | — | — |
| Camera sweep vs other cars | Missing (P2 known gap) | traffic spatial hash for candidate OBBs | P1 | S | HIGH/MED only; LOW/MIN city boxes only |
| Shoulder swap | Missing | — | P2 | S | — |
| Hood / first-person car cam | Missing | seat anchor from `seatPose` | P2 | S | — |
| Camera shake (explosions, recoil, crash) | Missing | — | P1 | S | off option for accessibility |
| Cinematic/action cam | Missing | — | Later | M | — |
| Speed FOV | Done: `camera.js` 59→72° | — | — | — | — |

## 6. Combat

Genre reference:
- **Melee:** GTA IV/V use soft lock-on (hold aim with no gun = fists stance), light and heavy attacks, block, dodge and counter, with
  knockouts. Sleeping Dogs is the high bar: free-flow combat against groups, highlighted counters, grapples and environment
  kills. Peds have **fight-back archetypes**: some return punches, gang members draw weapons, others flee. Police punch
  back or tase at 0–1 stars.
- **Firearms:** auto lock-on on console with free aim on PC, plus headshot multipliers and limb reactions. GTA IV/V have a
  **snap-to-cover** system with blind fire and peek. GTA V has a **weapon wheel** that slows time, with categories. Drive-bys,
  throwables (grenade, molotov, sticky), melee weapons (bat, knife, crowbar) and ammo/weapon pickups from dead enemies.
- **Damage model:** health + armor, regeneration to 50% (V), and Wasted → hospital with a fee.

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Two firearms, aim, recoil, reload, fire modes | Done: `combat/index.js`, `P3_NOTES.md` | Nightfall weapons, `gs_weapon_catalog` | — | — | — |
| **Fists / boxing (player)** | Missing | BladeArena `src/sim/animator.js` (kinematic stance/guard/stagger), `src/ai/melee_ai.js` (pure intent brain: aggression, block, parry, evade, counter), `hitreact` | **P0** | **M–L** | hit test = 2 capsule sweeps per swing; HIGH ragdoll on KO, MIN IK knockdown |
| **NPC fight-back archetypes** | Partial: carjacked driver may "fight back" (`P4C_NOTES.md`) | `melee_ai.js` parameters (aggression, blockChance…) as ped archetypes | **P0** | M | max simultaneous melee NPCs 4/3/2/1 |
| Soft lock-on / target cycling | Missing | `ai/perception.js` visibility | P0 | S | cone + 1 LOS ray on input |
| Melee weapons (bat, pipe, knife) | Missing | BladeArena weapon registry and damage rules (`src/sim/weapons.js`) | P1 | M | — |
| Headshots / limb multipliers | Missing: pedestrians use "simple hit volumes" | `gore` zones, humanoid bones | P1 | S | — |
| Weapon wheel (+ slow-mo) | Missing: 1/2 keys + scroll | — | P1 | S | — |
| More weapon classes (shotgun, SMG) | Missing | `gs_weapon_catalog` data | P1 | S each | — |
| Cover system | Missing | city box layout already used by camera; derive cover edges from building/car OBBs | P1 | L | edge query on input only |
| Throwables: molotov, grenade | Missing | `fire-fx`, `thermal`, `pools`, `flow` (petrol pool burns already), BladeArena throw arc | P1 | M | molotov pool cap per tier = fire-fx caps |
| Drive-by shooting | Missing (P3 known gap) | needs driving free-look (§5) | P1 | M | — |
| Police use of force (melee/taser at 1★, busted) | Missing | `guard.js` + melee brain | P1 | M | — |
| Health regen to threshold | Missing | — | P2 | S | — |
| Stealth takedown | Missing | — | Later | M | — |

## 7. Vehicles

### 7.1 Entry, exit and carjacking: the genre benchmark

- **Door choice:** GTA IV/V pick the nearest door. Tap enters as driver; holding enter on a friendly or taxi takes a passenger seat (V).
  OpenCity uses F for the driver seat and Shift+F for passenger, which is fine as an input. The difference is presentation.
- **Driver side, occupied:** the player opens the door and grabs the driver, who is pulled out and falls or stumbles. The player sits, closes the door
  and drives. The victim then reacts by archetype: flees, fights back, pulls a gun (V gang/armed peds), or begs or cowers.
- **Passenger side, occupied car:** the player opens the passenger door. If a front passenger is present, the player pulls them out first. The player then
  sits and **shuffles across, shoving the driver out of the far door** (IV/V). Rear passengers bail out on their own and flee
  after the driver is gone. Some freeze in panic and leave later.
- **Moving cars:** NPC drivers may speed off when the player approaches with a weapon drawn (later titles). Jacking a slow-moving car is possible
  while running alongside. **Bail out at speed** (hold exit) makes the player dive and roll, and the car keeps rolling.
- **Locked parked cars:** smash the side window with an elbow (glass falls), which can trigger the **car alarm**. GTA IV adds hotwiring under the dash.
- **Police cars** add or raise wanted. Jacking in front of police is a crime.

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Seat/door anchors, entry/exit validity, blocked exits | Done: `vehicle-dynamics` `seatPose/enter/exit`, `vehicles/interaction.js` | — | — | — | — |
| **Player visible while seated** (driving pose, hands on wheel) | Missing: `player.js:208` hides root while seated | NPC procedural seated pose in `life-view.js` (P4); `avatar/twobone.js` for wrists → wheel | **P0** | S–M | hands IK HIGH/MED only |
| **Animated entry/exit** (walk to door, reach, open, sit in, close; reverse) | Missing: player teleports to seat | §3 vehicle clips; door animation already driven by `vehicle` core `setPart` | **P0** | M | full sequence ≤ 30 m; snap beyond/MINIMAL option to shorten |
| **Animated carjack: driver pull-out** | Partial: logic done (`carjack.js`), victim ejected with hit reaction | §3 pair clips + `hitreact` stumble | **P0** | M | — |
| **Front + rear passenger pull-out / bail-out** | Partial: passenger spawned at opposite door and flees (`life.js:227`) | same pair clips; rear seats from `seats.json` | **P0** | M | rear bail stagger 0.3–0.9 s |
| Passenger-side entry with shuffle-across | Missing | `shuffle_across` clip | P1 | S | — |
| Victim archetype reactions (flee/fight/armed/cower) | Partial: flee or fight | ped archetypes (§8) + melee brain | P0 | S | — |
| Bail out at speed | Missing: exit only ≤ 0.5 m/s (`P2_NOTES.md`) | `bail_roll` + hitreact | P1 | S | — |
| Smash window / car alarm on break-in | Partial: timed break-in + glass sound | GameSystems `alarms` (detector logic), glass shatter (§7.3), alarm siren audio | P1 | S | — |
| 2-door front seat fold animation | Missing (`P5_NOTES.md` open item) | needs seatback hinge nodes in GameSystems generators | P2 | M | — |
| **Left-hand-drive fleet** | Planned: `BACKLOG_LHD_FLEET.md` | GameSystems generators | **P0 (do before carjack animation)** | S | — |

### 7.2 Handling and variety

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Raycast-suspension rigid body, tiers, tire slip | Done: `vehicle-dynamics` | — | — | — | already tiered |
| Traction control / stability assist / air control / anti-flip | Missing | `research/car_physics.md` items 3–5 | P1 | S each | free |
| Handbrake drift tuning, arcade feel per class | Partial | `vehicle-dynamics/tuning.js` | P1 | S | — |
| Classes: compact, sedan, coupé, SUV | Done: 4 models | — | — | — | — |
| Vans, trucks, buses, taxi, sports, muscle | Missing | GameSystems `scripts/car_*.py` generator pattern + schema 2 | P1 | M each | LOD2 ≤ 8k tris |
| Emergency: ambulance, fire truck | Missing (police Halden done) | fire system (`thermal`, `fire-fx`) for fire calls | P2 | M | — |
| Motorbikes / bicycles | Missing | needs lean physics + rider anim | Later | L | — |
| Boats / helicopters / planes | Missing (no water/airspace) | — | Later | XL | — |
| Car radio | Missing | §12 | P2 | M | — |
| Respray (paint) / repair / tuning shop | Missing; per-instance paint tint exists (`P5_NOTES.md`), damage restore API exists | `vehicle-dynamics` restore, tint materials | P1 | S–M | — |
| Personal vehicle / garage | Missing | `checkpoint` vehicle-scene | P2 | M | — |
| Headlights / indicators / brake lights on traffic | Partial: lamp channels in `vehicle/visuals.js`; no night | — | P1 (with day/night) | S | emissive only on LOW/MIN; light cones HIGH ≤ 4 |

### 7.3 Destructible cars

Genre reference:
- GTA IV has the deepest deformation: per-vertex dents that persist. GTA V has deformation plus **bumpers hanging and then falling off**,
  doors and hood detaching, **individual headlight/taillight breakage** (driving one-eyed at night), **side windows that
  shatter into granules**, **windscreens that crack and keep bullet holes** (laminated), tire bursts, and engine smoke
  that goes white → grey → black → fire → explosion countdown. Petrol leak trails can be ignited. Scraping makes sparks.
- Watch Dogs and Mafia III are similar with less deformation. Mafia I (2002) set the bar for panel-level damage.

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Zone damage, health, engine damage → power loss | Done: `vehicle-dynamics/damage.js` (4 zones) | — | — | — | — |
| Tire puncture, deflation, rim | Done: `P4B_NOTES.md` | — | — | — | — |
| Fuel leak → pool → fire → explosion | Done | `pools`, `flow`, `thermal`, `fire-fx` | — | — | — |
| **Engine smoke stages before fire** | Missing: `vehicle:engine-smoke` emitted at 38% (`damage.js:32`) but not handled in OpenCity; smoke only in fire path (`vehicle-fire.js`) | `smoke` extension already instanced in `vehicle-fire.js` | **P0** | **S** | emitter rate 1/0.6/0.3/0.1, MIN = sprite puff only |
| **Broken head/tail lights** | Missing: lamps are per-instance emissive materials (`vehicle/visuals.js:119`) | needs per-lamp mesh ids in sidecars; swap to "broken lens" material + emissive 0 | **P0** | S–M | material swap, free at runtime |
| **Bullet holes & cracks in glass** | Missing: glass hit = sound + sparks (`P3_NOTES.md`) | **Port** GameSystems/BlenderShared `gameplay/glass` (Godot): `glass_damage_model.gd` (pure function → JS), `glass_crack_mask.gd` (RGBA mask painting), `glass_pane.gdshader` (16 analytic hole descriptors, crazing) to a three.js `ShaderMaterial`; prefabs already include windscreen and side/rear car windows. BlenderShared `demo/lib/bullet_hole_mark.gd` for decal design. | **P0** | M | HIGH: 16 holes + 256² mask per pane, 6 live panes. MED: 8 holes, 128² mask. LOW: 4 holes, no mask (descriptor only). MIN: binary intact/broken |
| **Side window shatter (tempered → granules)** | Missing | glass `tempered dice` + shard pool; samples `glass_shatter_small/large`, `shard_settle` (GameSystems `audio/ogg`) | **P0** | S (after port) | granule instancing 400/200/80/0 |
| **Bent / dented panels** | Missing | `research/car_physics.md` item 7: per-zone morph or vertex-shader displacement from `zones` | **P0** | M | HIGH: per-vertex shader displacement on LOD0. MED: 2 morph targets/zone. LOW/MIN: darkened tint only |
| Detachable bumper/hood/doors | Missing: part pivots exist (`P5_NOTES.md`) | `vehicle` `setPart`, cannon body for loose part (sleeps fast) | P1 | M | loose parts 6/4/2/0, despawn 20 s |
| Scrape sparks + scrape loop sound | Missing | `fire-fx` spark pool, audio `slide_loop_hard` | P1 | S | — |
| Damage persists in save | Partial: zones/tires saved; visuals not yet | checkpoint snapshot | P0 (with above) | S | — |

## 8. Pedestrians & city life

Genre reference:
- **Density:** GTA V shows about 30–80 peds near the player downtown, with density maps per district and time of day. Far peds are
  cheap LODs that still animate. Watch Dogs 2 and Sleeping Dogs use dense night markets and crowds.
- **Archetypes:** businessperson, jogger, tourist with camera, homeless, gang member, street vendor and dog walker. Each has its own
  outfit pool, voice, walk style, schedule and reaction profile.
- **Scenario points** are authored spots for benches, bus stops, ATMs, phone calls, smoking, leaning, chatting pairs, street
  musicians, vending machines and window shopping. Peds walk to them, play the loop and leave.
- **Reactions:** bump into a ped and they shove back or insult. A drawn gun makes them hands-up or flee. Gunfire causes screaming panic that spreads. Some film with a
  phone, call police (the witness mechanic) or fight back. Car near-miss makes them jump aside and swear. Sirens make them look.
- **Navigation:** sidewalks on both sides, crossings at signals, jaywalking (with honks), avoidance with each other and the
  player, entering and leaving doors as spawn/despawn points, and walking into interiors for shops.

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Sidewalk graph, signalized crossing, utility goals | Done: `src/systems/population`, `life.js` | — | — | — | — |
| **Visible walking at distance (no gliding proxies)** | Partial: animated CC only within 24/18/13/9 m; beyond → single proxy mesh (`P3_NOTES.md`); 8–24 Hz ambient updates | `research/npc_logic.md` item 4–5 (crowd LOD, InstancedMesh + VAT for far tier) | **P0** | M | HIGH: CC ≤ 30 m, VAT ≤ 90 m. MED: CC ≤ 20 m, VAT ≤ 60 m. LOW: CC ≤ 12 m, VAT ≤ 40 m. MIN: VAT ≤ 25 m |
| **Density** | Partial: 8/6/4/2 live + statistical records | `population` density grid, spawn annulus | **P0** | M | live 40/24/12/6; ticks staggered by scheduler |
| Stride/speed sync (no foot slide) | Unknown, needs check: clip `setSpeed` used on player only (`player.js:163`) | CC `timing(ctx).speed` gives exact stride speed | P0 | S | — |
| Local avoidance ped↔ped, ped↔player | Partial: separation steering | `ai/steering.js` | P1 | S | neighbours 6/4/3/2 |
| **Ambient scenarios** (bench, phone, smoke, chat, ATM) | Missing | §3 social clips; scenario points generated with the city (benches, planters exist in plaza) | **P0** | M | active scenario peds 12/8/4/2 |
| Archetypes + outfits + walk styles | Missing: one outfit pool | CharacterCreator body sliders + clothing; `melee_ai` params as temperament | P1 | M | — |
| Reactions: hands-up, cower, insult, shove, film | Partial: flee + panic propagation | §3 clips, `ai/perception.js`, `spatial-hash` | **P0** | M | fear hops already capped |
| Car near-miss dodge | Missing | traffic spatial hash | P1 | S | — |
| Jaywalking / honks | Missing | — | P2 | S | — |
| Daily schedules (commute, nightlife) | Missing (no time of day) | `scheduler` + §11 day/night | P2 | M | statistical records only |
| Interiors (shops, bars) | Missing | `furniture` extension, `acoustics` room/portal graph | P1 (one shop) | L | interior streamed only when entered |
| Animals (dogs, birds) | Missing | — | Later | M | — |

**Probable causes of "NPCs don't walk properly" to verify first (S):** proxies that glide beyond the CC band, an ambient tick
of 8–24 Hz without pose interpolation, the 2 m sidewalk strip clamp after avoidance (`combat/pedestrians.js:273`), and walk clip speed not
matched to agent speed. Profile one block before adding density.

## 9. Police, wanted & crime

Genre reference:
- **Crime detection:** GTA III–SA had police that see everything. GTA IV/V added **witnesses** who must phone in (V: kill or scare the witness
  before the call ends to prevent it). Crimes seen *by police* register at once, including minor ones such as speeding into a cop car,
  punching or jacking.
- **Search:** GTA IV shows a **search circle** on the radar, sized by stars and centred on the last sighting. Leave it and stay
  unseen. GTA V shows **police vision cones** on the radar while the stars flash. The player must stay out of cones for a time that
  grows with stars. Saints Row and Watch Dogs use heat meters and scans.
- **Escalation:** 1★ is a foot cop or patrol car. 2–3★ add more units, ramming and PIT maneuvers. 3★+ adds a helicopter with a spotlight. 4★ adds tactical units. 5★
  gets heavy response. Spike strips and roadblocks.
- **Busted:** police tackle or arrest the player when stationary or slow at low stars, causing weapon loss and a bail fee. **Wasted** costs a hospital fee.
- **Clear stars:** respray shop when unseen, bribe pickups, or lying low.
- **Robbery:** store holdup (aim at clerk → cash register bag, faster if intimidated), ATM muggings (V random events), mugging
  peds (Saints Row has "mug" on any ped), armored-truck heists.

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Witness reporting delay, heat → stars, decay | Done: `src/systems/wanted/index.js` | — | — | — | — |
| Crime types | Partial: gunshot, assault, killing, carjack, breakIn, policeAssault | add `robbery`, `mugging`, `vehicleDamage`, `hitAndRun`, `brandish` | P0 (with robbery) | S | — |
| Stop witness (kill/intimidate before report) | Partial: `validWitness` callback exists | hook to `hands_up` intimidation | P1 | S | — |
| Search area visualisation (circle or cones on minimap) | Missing: search state exists, no UI | minimap (§13); officer view cones from `ai/perception.js` | **P0** (with minimap) | S | cones drawn HIGH/MED; circle LOW/MIN |
| Flashing stars during search | Missing | HUD | P0 | S | — |
| Ramming / PIT / boxing in | Missing | traffic controller + dynamics impulses | P1 | M | pursuit physical cars 3/2/1/0 |
| Spike strips | Missing | tire damage already exists | P1 | S | — |
| Helicopter + spotlight (3★+) | Missing | kinematic flyer + spotlight cone | P2 | M | 1 unit, spotlight HIGH/MED only |
| Busted / arrest | Missing | melee grab clips, `checkpoint` | P1 | S | — |
| Respray clears stars | Missing | paint tint + unseen check | P1 | S | — |
| **Mugging peds** (aim/press → hands up → drop cash) | Missing | §3 `hands_up`, `hand_over`; perception | **P0** | S–M | — |
| **Store holdup** | Missing | one shop interior (§8), timed cash bag (`missions` single-objective timer fits) | P1 | M | — |
| Rival gangs / turf | Missing | `ai/coordinator.js` squads | Later | L | — |

## 10. Economy

Genre reference: a money counter that animates the change, cash dropped by dead or KO'd peds and enemies, mission payouts,
hospital and bail fees, and shops. The shops are weapon/ammo store, clothing, barber/tattoo, car mod shop (respray, repair, armor, performance) and
property (safehouses that act as save points, businesses with income in V/SA). Collectibles reward cash. Stock market in V.

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| **Wallet / money state + HUD counter** | Missing | `checkpoint` provider for persistence | **P0** | S | free |
| **Cash pickups (dropped by peds, KO, robbery)** | Missing; ammo pickups exist (gold packs) | reuse ammo pickup code path | **P0** | S | pickup cap 24/16/8/4, despawn 60 s |
| Ped wallets (archetype-based amounts) | Missing | population records | P0 | S | — |
| Hospital / bail fees | Missing | `combat/state.js` respawn | P1 | S | — |
| Ammo/weapon store | Missing | weapon catalog, interior or walk-up counter | P1 | M | — |
| Car repair/respray shop | Missing | §7.2 | P1 | S–M | — |
| Safehouse purchase / save point | Missing | §15 | P1 | M | — |
| Clothing store | Missing | CharacterCreator clothing (outfit already swapped for player) | P2 | M | — |
| Mission payouts | Missing (no missions) | §11 | P1 | S | — |
| ATMs | Missing | scenario point | P2 | S | — |

## 11. Missions & progression

Genre reference: mission givers are shown by map blips. Start markers are glowing cylinders. Brief cutscenes or phone calls set them up. Ordered objectives use
on-screen text ("Get in the car", "Lose the cops"), mission checkpoints with retry-from-checkpoint, and clear fail reasons. Each
payout raises the completion %. Side activities: taxi, vigilante/police, ambulance, firefighter, races, deliveries, import/export,
rampages, stunt jumps and collectibles. Random street encounters (V "strangers", random events). Skills improve with use (SA/V:
driving, shooting, stamina, strength). Stats page.

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Single timed objective core | Partial: GameSystems `missions` (one active objective, evaluate callback, capture/restore) | `extensions/missions` | — | — | — |
| **Mission script runner** (ordered objectives, triggers, markers, fail reasons, checkpoint retry, payout) | Missing (`PLAN.md` P5 originally) | wrap `missions` per objective; `checkpoint` for retry | **P0** | M | 1 active mission; triggers via spatial hash |
| World markers (start corona, destination, enemy blips) | Missing | — | P0 | S | — |
| First 3 original missions | Missing | — | P0 | M | — |
| Random encounters (mugging in progress, car crash) | Missing | traffic + population events | P1 | M | — |
| Side activities: taxi/delivery, street race, **firefighter** | Missing | fire system (`thermal`, `fire-fx`, `smoke`, GameSystems firefighter mission demo in `docs/mission_system.md`) | P1 | M each | — |
| Stunt jumps / collectibles | Missing | — | P2 | S | — |
| Stats + completion % | Missing | — | P2 | S | — |
| Skills (driving, shooting, stamina) | Missing | — | Later | M | — |
| Phone (contacts, mission start, quick-save) | Missing (`PLAN.md` P5) | — | P1 | M | DOM only |

## 12. World

Genre reference: day/night cycle (GTA: 1 game minute ≈ 2 s, so a 48-minute day), streetlights and lit windows at night, car
headlights in use. Weather (rain with wet-road reflections, fog, storms) affects grip and ped behaviour (umbrellas, fewer peds).
Named districts with distinct architecture and density. Landmarks for orientation. Elevation, bridges, water and highways. The map unlocks
in stages (III/IV islands).

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Procedural grid city, plaza, 140 buildings | Done: 6×6 grid | `research/city_generation.md` | — | — | — |
| **Day/night cycle** | Missing: fixed sun (`main.js:52`) | lamp channels in `vehicle` visuals; facade window emissive | P1 | M | HIGH: shadow refresh on sun step (every 60 game-min). LOW/MIN: hemisphere light + fog only, no shadows |
| Streetlights | Missing | instanced poles, emissive; real lights HIGH ≤ 4 nearest | P1 | S | — |
| Weather (rain, wet roads, fog) | Missing | `smoke`/particle pools for rain; `vehicle-dynamics` grip scalar | P2 | M | rain particles 4k/2k/800/0 |
| Districts with identity, landmarks | Missing (uniform grid) | `city_generation.md` items 4–6 | P1 | L | — |
| Larger map / tile streaming | Missing | `city_generation.md` items 1–3, 7 | P2 | XL | — |
| Elevation, bridges, water, highway | Missing | — | Later | XL | — |
| Destructible props (lamp posts, hydrants, bins, benches) | Missing | `bottles` breakage pattern, `flow` (hydrant water) | P1 | M | knocked props 12/8/4/2 bodies |
| Shop-front glass | Missing | same glass port as §7.3 (`glass_prefabs` has 3 m shop front) | P1 | S (after port) | — |

## 13. Audio

Genre reference: a modular **engine synth** (RPM/load crossfaded loops per car class, gear shifts, backfires, turbo), tire
squeal driven by slip, crash crunches scaled by impulse with glass tinkle, scrape loops, door open/close/lock chirp, horns,
sirens (wail, yelp, hi-lo cycles; V lets cops change pattern by distance), police radio dispatch chatter on wanted change,
footsteps per surface for everyone, cloth foley, weapon tails that change with environment (street echo vs interior),
bullet whiz/crack and ricochets, ambience zones (traffic bed, birds by day, crickets at night, rain), **NPC barks**
(pain, panic screams, insults, reactions to the player's car), and **radio stations** (genre staple; licensed music plus
talk shows).

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Weapon shots, reload, impact, explosion (synth) | Done: `src/game/combat/audio.js` (16 voices) | Nightfall weapon audio | — | — | — |
| **Move to tiered voice pool** | Partial: separate weapon synth with its own context | GameSystems `extensions/audio` (voices 16/32/48, HRTF on high, buffer cache, rate limits, contact sounds by material pair, footsteps, `acoustics` muffling) | **P0** | M | off/low/mid/high already defined |
| **Engine synth per car** | Missing (only one `idle` cue) | Web Audio additive/granular: 2–3 oscillators + filtered noise, RPM from `vehicle` drivetrain | **P0** | M | player car full synth. HIGH: 4 nearby traffic engines. MED: 2. LOW: 1. MIN: player only |
| **Tire squeal / skid** | Missing | slip from `vehicle-dynamics` tires | **P0** | S | player + 1–2 nearest |
| **Crash crunch, glass break, scrape** | Missing (glass hit only) | `vehicle:impact` impulse; samples `glass_shatter_*`, `contact_metal_hard`, `slide_loop_hard` (GameSystems `audio/ogg`) | **P0** | S | rate-limit per car 4/s |
| Doors, hood, trunk, lock chirp, alarm | Missing | `door_hinge_creak` samples; synth chirp | P0 | S | — |
| **Footsteps player + NPC** | Partial: synth cues defined (`audio.js:136`), ped footsteps disabled (`pedestrians.js:115`), player none | `extensions/audio/footsteps.js` + `footstep_concrete/wood/metal/grass` samples | **P0** | S | NPC footsteps within 12/8/5/0 m |
| Sirens (wail/yelp/hi-lo), horn variety | Partial: single 2-tone synth (`audio.js:132`) | synth | P0 | S | 2/2/1/1 concurrent |
| City ambience bed (traffic hum, wind, birds/crickets) | Missing | 2–3 looped buffers mixed by density and time | **P0** | S | free |
| NPC barks (pain, scream, insult, "hands up") | Missing | original voice lines needed: record, procedural "vocalisation" synth, or local TTS bake to OGG | P1 | M (content) | 3/2/1/1 concurrent voices |
| Police radio chatter | Missing | baked lines | P2 | M | — |
| Interior/exterior muffling, street echo | Missing | `acoustics` room/portal graph | P2 | S | HIGH only |
| Car radio / stations | Missing | original or CC0 music, procedural DJ stingers; stream, don't preload | P2 | M (content heavy) | 1 decoded stream; off on MIN |
| Mixer, ducking (radio under dialogue), volume settings | Missing | `audio` master gains | P1 | S | — |

## 14. UI / HUD

Genre reference: a rotating **radar/minimap** (north or heading-up) with blips (missions, shops, safehouses, police,
enemies), GPS route line along roads to a waypoint, wanted stars, health/armor bars, money with change animation,
weapon icon + ammo, context help text ("Press F to…"), notifications/subtitles, a **pause menu** with full map and waypoint
placement, stats, brief log, settings and controls. GTA V adds the phone UI and weapon wheel.

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Health, armor, weapon, ammo, wanted, car HUD, prompts | Done/Partial: `index.html` ids | — | — | — | — |
| **Minimap (rotating, blips)** | Missing: CSS placeholder `.minimap` (`style.css:19`) | city layout + lane graph; render once to a canvas texture, then draw blips | **P0** | M | redraw blips 10/10/5/2 Hz; static base image |
| **GPS route to waypoint** | Missing | `traffic/graph.js` A* by travel time; path queue | **P0** | S | recompute on deviation only |
| Pause menu + full map + waypoint | Missing (Esc only releases mouse) | — | P0 | M | game sim paused |
| Money counter | Missing | §10 | P0 | S | — |
| Notifications / help text / subtitles | Partial: vehicle messages | — | P1 | S | — |
| **Settings** (mouse sensitivity, invert Y, FOV, volumes, quality, keybinds, subtitles) | Missing: Q cycles quality only | `host` quality | **P0** | S–M | — |
| Weapon wheel | Missing | §6 | P1 | S | — |
| Gamepad (Gamepad API) | Missing (`input.js`; P2 known gap) | — | P1 | M | — |
| Phone UI | Missing | — | P2 | M | — |
| Death/busted screens | Partial: fade + hospital | — | P1 | S | — |

## 15. Save / load

Genre reference: GTA III–IV save manually at safehouses. GTA V adds autosave after missions and phone quick-save. Saves cover mission progress,
money, weapons, stats, owned property and garage vehicles, time and weather. Multiple slots with a thumbnail, location and time played.

| Feature | OpenCity status | Reuse | Pri | Size | Tier notes |
|---|---|---|---|---|---|
| Quick-save/load (player, cars, damage, fuel, cargo, tires, ammo, pickups) | Done: K/L, one slot per seed (`vehicles/checkpoint.js`) | `checkpoint` coordinator | — | — | — |
| Save versioning/migration | Partial: pre-P5 Aster saves accepted | — | — | — | — |
| **Profile save** (money, weapons, missions, stats) | Missing: combat state, peds session-only (`P3_NOTES.md`) | add checkpoint providers | **P0** | S | — |
| Multiple slots + metadata | Missing | IndexedDB (localStorage size limits) | P1 | S | — |
| Safehouse save + autosave after mission | Missing | §10, §11 | P1 | S | — |
| Export/import save file | Missing | — | P2 | S | — |

## 16. Performance & accessibility

| Feature | OpenCity status | Reuse | Pri | Size | Notes |
|---|---|---|---|---|---|
| Four runtime tiers, sleeping sim, idle render suspension | Done | `host` | — | — | strong base |
| Per-tier budgets measured | Done (SwiftShader only) | — | — | — | GPU/headset numbers missing |
| **Auto-tier / dynamic resolution** from frame time | Missing | `host` quality events | P1 | S | needed once content grows |
| Main chunk ~1.4 MB, Vite warnings | Open | code-split by system | P2 | S | — |
| Far pedestrian VAT, BatchedMesh per tile | Missing | `research/performance_architecture.md` | P0/P1 | M | see §8 |
| HW GPU + Quest profiling | Missing | `GameSystems/docs/headset_testlab.md` | P1 | S | before WebXR |
| Remappable keys, toggle/hold aim, sensitivity, invert | Missing | — | P0 (with settings) | S | — |
| Subtitles for barks/dialogue | Missing | — | P1 | S | — |
| Colour-blind safe HUD, HUD scale, reduce camera shake/motion | Missing | — | P1 | S | — |
| Aim assist / difficulty | Missing | soft lock-on (§6) | P1 | S | — |

## 17. Quality-tier budget sketch for the new systems

All numbers are proposed upper bounds, to be confirmed by measurement in each phase's notes.

| System | HIGH | MEDIUM | LOW | MINIMAL |
|---|---|---|---|---|
| Action clips / IK | render rate ≤ 24 m, hand IK | 30 Hz ≤ 18 m | 15 Hz, no IK refinement | 8 Hz, root + state pose |
| Live pedestrians (CC / VAT) | 40 (CC ≤ 30 m, VAT ≤ 90 m) | 24 (20 / 60 m) | 12 (12 / 40 m) | 6 (– / 25 m) |
| Melee fighters active | 4 | 3 | 2 | 1 |
| Glass panes with damage state | 6, 16 holes, 256² mask | 4, 8 holes, 128² | 2, 4 holes, no mask | binary |
| Glass granules | 400 | 200 | 80 | 0 |
| Panel deformation | vertex shader LOD0 | 2 morphs/zone | tint only | tint only |
| Loose car parts (bodies) | 6 | 4 | 2 | 0 (hide) |
| Engine voices (non-player) | 4 | 2 | 1 | 0 |
| Total audio voices | 48 HRTF | 32 stereo | 16 | 8 |
| Cash/item pickups | 24 | 16 | 8 | 4 |
| Minimap blip refresh | 10 Hz | 10 Hz | 5 Hz | 2 Hz |
| Real dynamic lights at night | 4 | 2 | 0 (emissive) | 0 |

## 18. Recommended phase order for the vertical slice

The order follows the user's list but sequences dependencies. Cheap wins come first. The shared animation library goes before the features that need it.
Each phase follows the existing contract: GameSystems-first for reusable parts, sync, unit tests, browser smoke, and per-tier
measurements in a `docs/P*_NOTES.md`, followed by an independent T-pass.

| Phase | Theme (user items) | Contents | Depends on | Size |
|---|---|---|---|---|
| **P6** | **Driving feel & car occupancy** (8, 1) | (a) Mouse free-look while driving with auto-recentre and pitch clamp, plus a camera sweep against nearby cars. (b) LHD fleet backlog, done first because it moves the driver door that every carjack animation uses. (c) Action-clip foundation (§3) for the vehicle and carjack-pair families. (d) Visible seated player with hands on the wheel. (e) Animated entry/exit. (f) Animated driver pull-out, front and rear passenger pull-out or bail-out, and passenger-side shuffle-across. (g) Bail-out at speed. Victim reactions use the existing flee/fight paths. | — | L |
| **P7** | **Destructible cars** (4) | (a) Engine smoke stages on the existing `vehicle:engine-smoke` event. (b) Per-lamp breakage with sidecar lamp ids. (c) Glass port to three.js covering bullet holes, crack mask, tempered shatter and laminated windscreen, in a GameSystems `glass` extension also usable for shop fronts. (d) Per-zone panel dents. (e) Detachable bumper/hood. (f) Scrape sparks. (g) Save the visual damage state. | P6 (b) for final part labels | L |
| **P8** | **Sound pass** (3) | (a) Adopt GameSystems `audio` voice pool and tiers. (b) Engine synth. (c) Tire squeal. (d) Crash, glass and scrape sounds. (e) Doors and alarm. (f) Player and NPC footsteps. (g) Siren patterns and horns. (h) Ambience bed. (i) Basic mixer and volume settings. Barks are stubbed as non-verbal vocalisations until voice content exists. | P7 events for glass and crash | M–L |
| **P9** | **Pedestrians that live in the city** (2) | (a) Diagnose gliding: proxies, tick rate, stride sync. (b) Far VAT/instanced animated LOD. (c) Density 40/24/12/6. (d) Scenario points (bench, phone, smoke, chat). (e) Reaction clips: hands-up, cower, film, shove/insult. (f) Archetypes with outfit pools. (g) Car near-miss dodge. | P6 clip foundation | L |
| **P10** | **Fists & better gunplay** (6) | (a) Fists with soft lock-on, light/heavy, block/dodge, stagger, KO→get-up, from BladeArena kinematic animator + `melee_ai`. (b) Ped fight-back archetypes. (c) Police melee and busted. (d) Headshot/limb multipliers. (e) Weapon wheel. (f) Molotov via the fire stack. (g) Drive-by using the P6 free-look. | P6, P9 archetypes | L |
| **P11** | **Robbery & money** (5, 7) | (a) Wallet + HUD counter + save provider. (b) Ped wallets and cash drops. (c) Mugging: aim or press near a ped → hands-up → cash. (d) Witness intimidation. (e) New crime types. (f) Hospital and bail fees. (g) Walk-up ammo counter, respray (clears stars when unseen) and repair shops. | P9 reactions, P10 busted | M |
| **P12** | **Map, HUD & settings** | (a) Rotating minimap with blips. (b) GPS route via lane-graph A*. (c) Search circle/cones and flashing stars. (d) Pause menu with full map and waypoint. (e) Settings: sensitivity, invert, FOV, volumes, keybinds, tier, subtitles. (f) Gamepad. (g) Day/night with streetlights and car lamps. | P11 for shop blips | M–L |
| **P13** | **Missions & persistence** | (a) Mission runner over `missions` + `checkpoint`. (b) Markers. (c) Three original missions using jacking, a chase, a robbery and a fight. (d) One side activity (taxi/delivery or firefighter, reusing the fire stack). (e) Profile save with slots and a safehouse. (f) Autosave after missions. | P6–P12 | L |

Why this order:

- **P6 first:** the user's top complaint and the camera fix are cheap. The action-clip foundation unblocks P9 and P10.
  LHD comes first so carjack animation is authored once on the correct side.
- **P7 before P8:** glass, crash and part-detach events give the sound pass something to play. Engine smoke
  is a one-day win that already has its event.
- **P9 before P10/P11:** melee opponents and mugging victims need archetypes, reaction clips and enough
  peds on screen.
- **P12 late but before missions:** the minimap and GPS matter most once there are destinations (shops, missions). If
  playtests show players getting lost, move the minimap alone to P8.
- **Deferred beyond the slice:** cover system, bikes/boats/aircraft, helicopters, radio stations, larger streamed map,
  weather, interiors beyond one shop, rival gangs, skills.

## 19. Risks and open questions

- **Animation quality ceiling.** Procedural clips are cheap and body-adaptive, but pull-out and punch choreography is the
  hardest kind to make convincing procedurally. Plan a review gate in P6 with screenshots or video of the pair clip before
  building more. Fallback: hand-keyed clips baked through CharacterCreator `blender/bake_clips.py`.
- **BladeArena runs on Rapier; OpenCity uses cannon-es.** Reuse the **pure** parts: kinematic animator, melee brain and damage
  rules. Do not port the Rapier active ragdoll. Use `hitreact` for knockdowns.
- **Glass system is Godot-only.** The damage model and fracture logic are pure math and port cleanly. The shader port to three.js is the
  main risk. Keep a MINIMAL "intact/broken" path so low tiers never pay for it.
- **Voice content.** Barks, police radio and car radio need original audio. Decide the source before P8: record, synthesise
  vocalisations, or bake TTS locally. Never use game rips.
- **Measurements so far are SwiftShader only.** Density increases in P9 must be validated on a hardware GPU before targets
  are locked.
