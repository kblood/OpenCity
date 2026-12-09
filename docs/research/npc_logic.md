# OpenCity: city NPC logic and crowds

Research only. Budgets are design targets for Quest-class hardware, not measurements. The P3 SwiftShader frame times (384 ms HIGH) say nothing about device cost, so every number below must be measured on a headset before it is trusted.

## 1. Sources and what they support

- Hitman crowds (Fauerby, GDC Europe 2012 slides): lightweight crowd steering plus behaviour selection, about 1,200 agents per crowd with about 500 on screen, and crowd agents promoted to full AI on demand. [slides](https://media.gdcvault.com/gdceurope2012/Presentations/Programming/Kasper_Fauerby_Programming_CrowdsInHitman.pdf)
- Hitman AI architecture (Game Developer article on the 2013 Vehkala talk): most characters run crowd AI, and any character can be possessed by a behaviour tree. [article](https://www.gamedeveloper.com/design/the-ai-of-hitman-2016-)
- Assassin's Creed Unity (Cournoyer, GDC 2015, "AI Recycling"): a pool of about 40 full AIs and 120 high-res models supports about 10,000 crowd NPCs on screen, swapping low and high detail as the player moves. Figures come from the abstract and secondary coverage, not the slides. [GDC Vault](https://gdcvault.com/play/1022411/Massive-Crowd-on-Assassin-s)
- F.E.A.R. (Orkin, GDC 2006): three states plus a GOAP planner for squads. [talk](https://archive.org/details/GDC2006Orkin)
- Infinite Axis Utility System (Mark, GDC): scores considerations per action and picks the best one. [GDC Vault](https://www.gdcvault.com/play/1018040/Architecture-Tricks-Managing-Behaviors-in)
- ORCA (van den Berg et al.): velocity-based pairwise avoidance, linear in neighbour count. [paper](https://gamma.cs.unc.edu/ORCA/publications/ORCA.pdf)
- Continuum crowds (Treuille et al., SIGGRAPH 2006): a density and potential field steers whole crowds without per-agent collision checks. [paper](https://grail.cs.washington.edu/projects/crowd-flows/continuum-crowds.pdf)
- GPU crowd rendering: vertex animation textures (VAT) in GPU Gems 3 ch. 2 [chapter](https://developer.nvidia.com/gpugems/gpugems3/part-i-geometry/chapter-2-animated-crowd-rendering) and impostors with pseudo-instancing [paper](https://www.researchgate.net/publication/220979001_Impostors_and_pseudo-instancing_for_GPU_crowd_rendering).
- GTA V population: I found no developer source. Only mod documentation (density settings, time-of-day scaling), so I have not described its internals.

## 2. Decision architectures

| Approach | Cost per agent | Fit for OpenCity |
| --- | --- | --- |
| FSM | Lowest; a switch per tick | Good core, but states multiply fast |
| Hierarchical FSM | Low; same as FSM | Best for pedestrians (Ambient / Walk / Flee / Investigate / Downed) |
| Behaviour tree | Medium; re-walks the tree each tick unless cached | Good for scripted missions; overkill for ambient peds |
| Utility (IAUS-style) | Medium; N considerations per goal | Good for choosing among ambient goals (`utility.js` already exists) |
| GOAP | High; planner search, needs a budget | Squad leaders only, if at all; too costly for crowds on Quest |
| Crowd-level steering/flow | Very low per agent | Used for far or statistical peds |

Recommendation: HFSM at the top, with a utility scorer for "what next" goals. GOAP stays out of the pedestrian path.

## 3. Mapping onto `extensions/ai`

Reuse as is:
- `createAIWorld`, the stimulus bus, `hit`, `setPhysicalState`, and the intent-only output contract. The host keeps owning bodies.
- `perception.js` (`look`, `hear`, `updateAwareness`). Hearing already gives bearing and memory without line of sight, which fits gunshot and crash reactions.
- `utility.js`, `steering.js`, `nav.js` (grid, re-plan on box change).
- `coordinator.js` `createHorde` for panic groups, and `createSquad` for police.
- `guard.js` as the police brain, with the wanted tier feeding its alert level.

Add:
1. `pedestrian.js`: HFSM plus utility, with a schedule and needs-lite (`energy`, `errand`, `social`) that drive goals. Ticks at 5–10 Hz, not the guard's 30.
2. `spatial-hash.js`: 2D hash with cell size of about 12 m. Used by fear contagion and crowd neighbour queries. Needed because `ai.stimulus` otherwise scans every agent.
3. `population.js`: density grid, spawn/despawn, and statistical records (section 5).
4. `crowd-lod.js`: assigns each ped a tier and sets its brain rate, perception ray share, and mesh/anim tier.
5. Carjack reaction: an occupant state in `pedestrian.js`, triggered by `traffic` vehicle events (P4 plan).
6. `extensions/wanted`: heat accumulator and escalation (section 6).

Config: `WORLD_DEFAULTS.tickRate` is global. Give each agent its own tick interval, or use a second world for pedestrians, so 30 Hz guard decisions don't set the crowd cost.

## 4. Per-tier design (design targets, main-thread CPU per frame)

Frame budget: 13.9 ms at 72 Hz. Pedestrian AI, steering and animation share about 2.5 ms CPU and 1 ms GPU.

| Tier | Radius | Peds | Brain Hz | Animation | Mesh | Draws | CPU target |
| --- | --- | --- | --- | --- | --- | --- | --- |
| HIGH | 0–20 m | ≤12 | 10 | Full mixer, 30 Hz | CharacterCreator skinned | ≤12 | ≤1.0 ms |
| MEDIUM | 20–45 m | ≤40 | 5 | Mixer at 15 Hz, bones skipped off-camera | Reduced-bone CC | ≤40 (batched by material) | ≤0.8 ms |
| LOW | 45–90 m | ≤100 | 2 | Frozen pose, VAT per-instance frame | InstancedMesh, 2–3 VAT clips | ~3 instanced | ≤0.5 ms |
| MINIMAL | 90 m+ | 300+ records | 0.5–1 (record step) | None | None; spawned on approach | 0 | ≤0.2 ms |

Ray budget: `raysPerTick` scales by tier (HIGH 12, MEDIUM 8, LOW 2 per tick). Only HIGH and MEDIUM agents do sight rays. LOW peds hear and react to events.

Visible total: 50–200 by design, with the HIGH and MEDIUM counts as the dominant cost.

## 5. Population management

- Density map: per 20 m cell, a target count from zone type (sidewalk, plaza, park) and hour. Spawn only in an annulus 35–60 m from the camera and outside the view frustum. Despawn beyond 90 m, or behind the camera past 25 m.
- Hysteresis: spawn when count falls below 80% of target, despawn only above 110%. This prevents popping.
- Statistical peds: a record `{lane, s, speed, state}` advanced at 1 Hz with no mesh or body. On promotion, snap to the nearest lane point and fade in.
- Promotion and demotion follow the tier radius, with a 5 m margin so peds don't flip at the boundary.
- Cap total live bodies (physical ragdolls: at most 4 at once, the rest IK, as the P3 pool already does).

## 6. Panic, police, and carjacks

Panic/flee propagation:
- A gunshot or crash posts a stimulus. Peds within radius gain fear, scaled by distance and perception.
- Fear spreads through the spatial hash, at most 2 hops per tick and a fixed number of neighbours per hop. Fear decays over about 5 s.
- Thresholds: notice (look, pause) → flee (run to the nearest exit from the crowd's flow) → hide (after a timeout). Pedestrians who see the shooter get a stronger fear value.

Police escalation (wanted stars):
- Crimes add heat when witnessed (perception) or reported (a witness whose fear is high). Heat decays only out of sight.
- Stars set the police spawn tier and alert level: 1 star sends a patrol car; 3+ adds a squad (`createSquad`); 5 adds a roadblock.
- Search: after losing sight, the search radius grows with time since last seen, following the guard's `investigateFor` memory.
- Escape: out of sight and beyond range for N seconds, heat cools; the squad returns to patrol.

Carjack reaction (victim driver):
1. Startled (0.3 s): the driver looks at the door, pauses steering.
2. Choice from personality and the attacker's weapon: comply (hands up, exit the car), flee on foot, or fight (hitreact knock-down when the attacker hits).
3. Driver exits via the vehicle door anchor; flee or fight takes over the pedestrian brain.
4. Witnesses within hearing get a voice/alarm stimulus and react.
5. The driverless car goes back to traffic AI. If the car is moving, it coasts with the physics model; the traffic lane logic resumes once speed is under a threshold.

## 7. Prioritized implementation list

1. Fix the rate model: per-agent tick intervals (or a second world) and tiered ray budgets. Without this, nothing below scales.
2. `population.js` with the density grid, spawn annulus and hysteresis. Measure visible count and CPU at 50 and 200.
3. `pedestrian.js` HFSM with utility goals and a 5–10 Hz tick. Reuse perception.
4. `crowd-lod.js` plus tier-driven animation throttling on CharacterCreator skins.
5. Far-tier rendering: InstancedMesh with VAT for LOW. Measure draw calls on device.
6. `spatial-hash.js`, then panic propagation with fixed hop and neighbour caps.
7. Carjack occupant state, triggered by vehicle events from the P4 traffic work.
8. `extensions/wanted` heat and star tiers, driving `guard.js` and `createSquad`.
9. Statistical record promotion and demotion. Defer until the first 1–4 are measured.
10. ORCA or flow fields only if measured crowd density in one block shows steering as the bottleneck. Start with the existing separation steering.
