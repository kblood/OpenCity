# OpenCity — active goals and lane tracker

The coordinator checks this file every 30 minutes, after the play-test of 2026-12-03. Each goal has
acceptance criteria that a player can see. A lane is done only when its **player check** passes:
- The real game boots at default quality on the hardware GPU.
- Real key and mouse input drives it.
- Screenshots come from several camera angles, and the agent has looked at them and described them honestly.
- Every quality tier is checked.

Green unit tests or staged smokes alone are not "done".

Status values: `running` · `review` (waiting for the user) · `merge` (verified, waiting for the coordinator to merge or promote) · `done` · `queued`.

## Wave A: fix what the play-test found (running)

| # | Goal | Player-visible acceptance | Lane | Status |
|---|---|---|---|---|
| A1 | **Solid cars** | Driving into parked, moving, stopped, police and truck targets at 30 and 60 km/h never passes through, on every tier and on both physics backends. | Sonnet + Opus A1b | **done** (e49059b…9c40116; A1b b0efc01 + GameSystems ea4b9bb crash-tilt guard: 80 Jolt head-on trials, 0 pass-through/ride-over) |
| A2 | **Every traffic car has a driver** | Every moving traffic car in view shows a seated driver (and passengers where seated) at any distance where the car is visible. A carjack ejects them. | Sonnet: pass-through + drivers | **done** (0 driverless cars over ~490 in-view samples). Open: driver head blends with tan seats at distance. |
| A3 | **Visible crumpling, any model** | Find the root cause of "zero dents in live play". Deformation is model-agnostic: attach to any vehicle mesh and it crumples where hit, with descriptors as optional extras. The rammed door and the rammer's front visibly cave in from any angle. It is proven on all five cars with descriptors off, on one unprepared GLB and on a box car. | Opus + Sol: deformation + S-reverse | **nearly done** (A3c, Opus, GameSystems `a5af32f`). Root cause of the shallow car-to-car dents: the physics contact sits on the collision box 5–10 cm outside the skin, and that gap was subtracted from a 21 cm, 0.7 m-wide dish. Fix: snap every hit onto the pristine skin, an energy-based depth (linear in Δv, flank 1.5× softer), and a footprint 1.5× wider than tall. A 40 km/h T-bone now crushes the door 0.40–0.41 m and the rammer's nose 0.32–0.34 m on all four tiers (before: door 0.12–0.20 m); the head-on and rear hits crush 0.3–0.45 m. With rigs off, box and raw, all dent deeply. Highway rear hit on traffic moving at 72 km/h (41 km/h closing, `--trafficAt=highway`): 0.45 / 0.46 m. Aster roof fixed (`skyGlass`). Bench worst frames 31.7–34.4 ms, the 300 s seed-1704 loop passes, 609 tests pass. Door, nose, head-on and rear read clearly from the face, the diagonals and above. **Open**: a corner hit reads only as a folded wing from a straight-on face view (the diagonals show it), and the struck highway car's tail was photographed from too far away to judge. See docs/P6A_DAMAGE_NOTES.md. |
| A4 | **S reverses** | Holding S brakes, then reverses below about 1 m/s. W brakes when moving backwards. README updated. | Opus + Sol: deformation + S-reverse | **done**. Hardware GPU, Jolt, default MEDIUM, real keys. Held S braked from 30 km/h, engaged reverse by 0.69 m/s and reached −3.12 m/s. W braked while reversing and then drove forwards. |
| A5 | **The city feels alive** | Busy sidewalks on every visible street (target 40/24/12/6 walkers per tier, measured). Distant walkers animate. Groups, idle activities (chat, bench, phone) and props. Every nearby road has moving cars, plus small events (honk, jaywalk, pull-out). HIGH p95 stays at about 16.8 ms. | Sol: city life (3b1aed2…97f7f70) | done: 40/24/12/6 walkers, pairs, benches, phones, honks, jaywalks, city-loop 0 anomalies. Open: HIGH draws went 318→525. |
| A7 | **Graphics optimisation (caching, instancing)** | Profile on the hardware GPU (GPU timer queries per pass, CPU marks per system, PG_GPU_RESULTS.md baseline). Then cut draw calls and CPU per frame: instancing or `BatchedMesh` for buildings, props, parked cars, wheels and far pedestrians. Merged static city geometry per tile. Shared or cached geometry and materials (no per-instance clones unless deformed). Texture atlases. Shader and pipeline precompile (`compileAsync`) and prewarm. Cached or static shadow maps for the static city. Frustum culling and distance LOD. Reuse of render targets. Measurable result: per-tier draw calls and frame-time p95 before and after, no visual regression (screenshots compared), and ~0 idle cost kept. Coordinate with A5 (pedestrian instancing) and A3 (deformed cars become unique). | Sol: A7 graphics (0854ba9, 5818e88) | A7b/A3b/A7c done. A7d **done** (8b21bf0…9234a14): batched wheel pivots and opaque lamps; draws down in all 16 pairs; HIGH drive p95 15.3–15.9 ms (target met); MEDIUM drive p95 14.8 ms (target 11–12 missed); worst frames still 48–107 ms. A7e **done in part** (Sonnet NT): crash dents are time-sliced with incremental normals and the engine-smoke shader is warmed, so MEDIUM drive worst frames fall from 65–156 ms to 31–45 ms and p99 is at or below 20 ms in 4 of 5 runs; far-pedestrian instancing was not needed (crowd p95 4.9–10.2 ms); idle and MINIMAL-crowd long intervals are render cadence. Not met: HIGH drive still has 1–25 intervals of 33–35 ms per 60 s (500-draw frames, `renderSubmit`-bound). The scenario smoke wall-exit step now waits for the animated exit and passes on the GPU. Details in docs/A7_GRAPHICS_NOTES.md. |
| A6 | **Animation system and car entry** | A model-agnostic `anim-graph` GameSystems extension: masked layers, additive layers, inertialized blending, a state machine, timeline events, interaction anchors with motion warping and IK (one clip fits the Vireo, Halden and Tolvan), paired carjack actions, tiers. Aster entry, idle, exit and driver pull-out on a review page. | Opus: anim-graph (GameSystems `feature/anim-graph` e0baa39) | **approved** 2026-12-03. A6b joint limits **done** (GameSystems `feature/anim-limits` d37f851: hinges, swing/twist cones, limit-aware IK, tiers, review toggle; worst remaining correction 9°). Open: ankle roll on dragged victim and Tolvan step, head near door frame, Tolvan climb clip, seat slide, rear-seat clips, no steering-wheel node, 0.5 KB/update in contact runner. **B1 running (same Opus lane).** |

After Wave A, the coordinator merges and promotes:
- GameSystems branches go into `main` (worktree `temp/gs-main`).
- The OpenCity work is on master.
- The two-backend browser matrix runs on a quiet machine.
- The user gets a short "what to try" note.

## Wave B: complete the first playable loop (queued, start as Wave A lanes free up, at most 4 lanes)

| # | Goal | Depends on | Plan phase |
|---|---|---|---|
| B1 | **done** (70a72c7; 84/84 on all tiers; open: NPC-carjack passengers flee instantly, no seat-slide clip, replay lacks rear occupant, canned bail fall) Integrate anim-graph into OpenCity: player entry and exit, a visible seated player, carjack pull-out of the driver and passengers, NPC carjacks, police extraction, bailing out at speed | A6 approved by the user, A2 | P6 / P6b |
| B2 | Sound pass: engine synth, tyre squeal, crash by material, doors, horn, sirens, footsteps, city ambience — **done** (OpenCity a6ca015, GameSystems 9562ed7 fast-forwarded into `main`); left: barks, police radio, car radio | — | P8 |
| B3 | **done** (d377092, 7014ccd; GameSystems `feature/opencity-melee` 552c91f) Melee: jab and cross, block, lock-on; NPCs fight back or flee; police melee | A6 (layers) | P10 |
| B4 | **done** (59c6225…5aaf803; left: ATMs, shop inventory, vehicle ownership) Money and robbery: wallet, cash pickups, mugging, store holdup, hospital fee, busted and bail | — | P11 |
| B5 | **done** (5d5bdd9…fa0638f) Minimap, GPS, pause map, settings menu, gamepad | — | P12 |
| B6 | **done** (dd22c37…5181f5a; wet grip on GameSystems `feature/opencity-wet-grip` f35edeb, integrate at the Wave A merge; left: fog, storms, seasons, reflections) Day/night, streetlights, working headlights, rain with wet grip | — | P12 + new |
| B7 | Police escalation and "police know your car": witnesses describe the model and colour, a scanner voice, losing them by switching or respraying, spike strips, roadblocks with trucks, a heavy unit at 4★, a helicopter with a spotlight | A1 | new |
| B8 | Smashable street props: lamp posts, hydrants that spray water, bins, benches, fences | A1 | new |
| B9 | **done** (75d7b08…a58c764; V replay, Z photo; explosion rewind unverified) Crash replay and photo mode (last 20 s) | A3 | new |

## Wave C: grow into a full open-world crime game (backlog, ordered)

| # | Goal | Notes |
|---|---|---|
| C1 | **done** (a9bbed9…04bb6c5; left: uninterrupted 3–6 min runs unverified, more missions, voiced dialogue) Missions: a runner on the `missions` and `checkpoint` extensions, three original missions, save slots, a safehouse, a phone for contacts | P13 |
| C2 | **done** (158f082…abc08ee; drive replay had traffic off; p95 regression passed to A7c) Districts and a highway: docks with a container yard, downtown, suburbs, a park, a ring highway with ramps, landmarks; then tile streaming for a larger map | new |
| C3 | **done** (0bde396…0921963; staged approaches, siren loudness unmeasured) Emergency services: an ambulance for the injured, a fire truck for car fires; paramedic and firefighter side jobs | new |
| C4 | Gangs and turf: gang cars and colours, rival fights, territory heat, drive-bys | needs B3 and drive-by aiming |
| C5 | Trailers and 3-axle trucks on Jolt's native wheeled vehicle and hitch, plus a tow truck | backlog |
| C6 | Motorbikes on Jolt's motorcycle controller, with a rider animation set | needs A6 |
| C7 | **done** (51c334f…66a8fca; replay used staged starts with traffic off) Side activities: taxi, delivery, street races, stunt jumps, collectibles, stats | needs C1 |
| C8 | **done** (51b0606…bcd95a2; left: clothing; polish: fading smoke puffs and loose debris stay briefly after a repair) Shops and interiors: a convenience store, an ammo shop, a respray and repair garage, clothing | B4 |
| C9 | Car radio with original generated music and DJ voices (Kokoro), police radio chatter | B2 |
| C10 | Water and boats (Jolt buoyancy), then air vehicles | large |
| C11 | Pedestrian schedules (commute, nightlife), archetypes and outfits, animals | A5 |
| C12 | Automatic quality tier from frame time, multithreaded Jolt where cross-origin isolation allows it, the WebGPU experiment | PG |
| C13 | Accessibility: remapping, subtitles, colour-blind HUD, reduced motion, aim assist | B5 |
| C14 | Late backlog: a left-hand-drive fleet ([BACKLOG_LHD_FLEET.md](BACKLOG_LHD_FLEET.md)) | user decision: late only |

## Wave D: keep finding features (standing goal)

When the open goals are under control (Wave A done, or fewer than 3 unstarted items in Waves B and C), start a **feature-discovery lane**, at most one at a time:
1. Play the current build as a player: real input, a 10-minute free roam, and a city-loop report.
2. Compare it with what players expect from the open-world crime genre, without copying any specific game.
3. Re-check docs/research/gap_analysis.md.
4. Propose new features and polish items, ranked by player impact and cost.
5. Append them to Wave C with acceptance criteria, and flag the top 3 to the user.

Also add every bug, rough edge and "feels wrong" moment the lanes and play-tests find here, as small fix goals.

## Standing rules for every lane

- GameSystems: work on branches in `temp/` worktrees made from `main`. Never touch the main checkout `GameSystems/`. Use no junctions, and never `worktree remove --force`.
- OpenCity: commit exact paths only. Take the shared `.build-lock` for builds and browser runs. Each lane uses its own ports, and none touches 5173 (the user's dev server).
- Before starting or extending a Sol/Luna (codex) lane, check the ChatGPT 5-hour window in the newest ~/.codex/sessions log (`rate_limits.primary.used_percent`). When it is full, use Sonnet or Haiku instead (Claude NT outside its blocked hours, otherwise the main Claude provider); never spend credits. Cancel running codex lanes as soon as the window hits 100%.
- Claude NT (claude_personal) is off-limits Mon–Fri 06:00–15:00 local time; weekends any time. In that window, use codex (Sol/Luna) or the main Claude provider, and move running NT lanes off it at 06:00.
- Commit and push after every verified commit (OpenCity master → origin kblood/OpenCity; GameSystems branches → origin). Local-only work can be lost. Use original content only. Every system has four quality tiers and near-zero idle cost.
- Reusable systems go into GameSystems as standalone, model-agnostic extensions (vehicles, damage, animation). OpenCity keeps a thin game layer.

## Loop log

The coordinator appends one line per check: the time, the lane changes, and what was merged or started.

- 2026-12-04: A3c (Opus): deep dents. GameSystems `a5af32f`: contacts snap onto the skin, energy-based depth, wide footprint, 10 new tests. OpenCity: sky-facing glass so the Aster reads closed, plus the head-on, rear, highway rear and roof-all smoke cases. Door 0.40 m and nose 0.33 m at 40 km/h on every tier (was 0.12–0.20 m). Bench and loop pass. Not marked done: corner-from-face and the highway struck tail are still subtle.
- 2026-12-04: A7f is done (Sonnet NT). Pristine cars merge their glass panes into one mesh per car, mirrored parts and lamp housings batch, and the shop signs share one atlas (GameSystems `static-instances` batches the storefront boxes). Uncapped drive, five pairs: HIGH draws 468→322, submit p50 7.9→5.9 ms, p95 15.2→12.7 ms, p99 27.3→16.3 ms, frames over 33 ms 44→22; MEDIUM draws 437→223, p95 13.4→11.2 ms. Screenshots on all four tiers match the control; 592 tests, damage, crash and crime smokes pass; the 300 s city loop passed twice and failed one soft dispatch-timeout once.
- 2026-12-04: Sonnet NT test lane. Lock runner fixed (`d6bbd9c`: ENOENT, EPERM, EBUSY or a vanished `.build-lock` retries instead of exiting, dead owners are reclaimed, release never throws; 7 tests; `a7f-lock.mjs` and the A3 `a3-locked.mjs` wrapper got the same ENOENT retry). B1 smokes updated and green on the hardware GPU: opencity-smoke legacy, life, vehicles, camera and scenarios segments and scenario-smoke each passed twice (the full smoke is over 14 minutes, so it runs per segment). Over-strict assertions fixed: the seated pose is the rider puppet, not `player().position` (the capsule stays suspended at the door); a settled rear passenger sits behind a closed door; rollover recovery presses G until the car is upright. Carjack assertion (markers, animated, landed exit) passes.
- 2026-12-04: A3 every-angle check run on all four tiers with separated views (`098a821`). Not marked done: car-to-car dents at 40 km/h are modest and a rear hit on faster-moving traffic was not achieved in six attempts. Bench and 300 s loop pass. Details in docs/P6A_DAMAGE_NOTES.md.
- 2026-12-04 08:11: A3 is in the playable build (`61176bd`, GameSystems `d8b1b1c`). Sync now requires the crumple module, impacts go through the mesh queue, and door liners follow crushed panels. A4 passed on the hardware GPU with real keys. The A3 tier and model screenshot matrix is queued for the shared lock.
- 2026-12-04 08:36: GameSystems `c6a9e8f` moved coarse door liners behind the bent skin. Hardware Jolt captures showed the parked-door and nose dents in close-ups, with weak visibility from chase. The five rig-free models passed the geometry checks. Sol's 5-hour window reached 100%. The remaining queued A3 runs are under `temp/opencity-a3-verify` and the outstanding review follows the Claude NT standing rule.

- 2026-12-03 22:40: The ChatGPT 5-hour window was at 100% (resets 23:38) and credits were being spent. The user asked to check that limit before every codex launch and to use Sonnet or Haiku while it is full. B3b and A7e were moved from Sol to Sonnet on Claude NT. Rule: check ~/.codex/sessions rate_limits before any Sol/Luna lane.
- 2026-12-03: A7d is done (fewer draws everywhere, HIGH target met, MEDIUM not). The GPU smoke stops at the old carjack hit-reaction assertion, passed to B1. A7e started (Sol): worst-frame spikes, then far-pedestrian instancing.
- 2026-12-03: B3 melee is done (combos, block, sidestep, lock-on, pistol-whip, takedown, civilian fight-back, police melee arrest). My review of the captures: the player's guard reads as a squat with the knees bent and the arms hanging, and the takedown overlaps the bodies. The crime smoke timed out waiting for the parked-car refill. B3b polish started (Sol). HUD FPS reads 21–30 on MEDIUM in the captures (A7d).
- 2026-12-04: B3b done (Sonnet NT), pushed 4636e47/611cff0/51fc0f8. Guard stance and takedown spacing verified on all tiers; parked-car refill fixed (counts the whole kerb pool); flaky combat/melee smokes made deterministic. 563 tests pass; 300 s MEDIUM loop clean. Open: balance question, whether a hit player should get a short grace period against rapid jabs.
- 2026-12-04: B1 car entry done (Opus NT), pushed 70a72c7. Entry/exit/bail/carjack (incl. passengers, police extraction, NPC carjack) on all 5 models, 84/84 on all tiers; 564 tests. Open: carjack assertion in opencity-smoke.mjs written but unrun (verification lane started); NPC-carjack passengers flee instantly; no passenger-slide clip; replay lacks rear occupant; bail landing is canned, not ragdoll.
- 2026-12-04: A1/A2 lane (Sonnet NT) finished but A1 NOT met: Jolt head-on at 60 km/h still passes through or rides over in 2 of ~20 trials. Cannon is solid; side impacts solid; every traffic car has a driver (0 missing over ~490 in-view samples), though drivers are hard to see at distance. Pushed e49059b/442d53f/20fd375/9c40116. A1b (Opus NT) started on the Jolt head-on root cause. A7e told to stop holding the build lock for hours.
- 2026-12-04: A1b done (Opus NT). The Jolt head-on ride-over is a chassis-box wedge: the faces meet above the centres of mass, the pair pivots (one nose climbs) and the rammer's full throttle slides it up. It was not CCD, substeps or the body attach. The fix is a vehicle-dynamics tilt guard that limits pitch and roll to 1 rad/s during car-to-car contact and leaves yaw free (GameSystems `feature/vehicle-crash-tilt` ea4b9bb, fast-forwarded into `main`). Browser, Jolt, GPU, real keys, LOW/HIGH 4 per cell plus MEDIUM/MINIMAL and a from-rest pass: 80 trials, 66 solid, 0 pass-through or ride-over, 14 inconclusive (chases out of reach), worst lift 0.03 m. Open: the build lock is starved by a lane's tight retry loop.
- 2026-12-04: A7e partly met (Sonnet NT). Crash dents now spread over frames (3 ms budget) and the smoke shader is pre-warmed: MEDIUM drive worst frame 34–156 ms → 31–45 ms, and frames over 33 ms per minute 18 → 1. HIGH drive still has 33–35 ms frames, limited by CPU draw submission at 450–500 draws, so A7f (Sonnet NT, draw-call reduction) started. The scenario smoke wall-exit step failure (exit is now animated) was handed to the carjack-verification lane. The codex limit check found only stale data, so Sonnet was used.
- 2026-12-04: A1b done (Opus NT). Root cause: on a head-on hit the two box chassis tip into a wedge and one car climbs it. Fix: a general crash-tilt guard (GameSystems ea4b9bb). Coordinator found that A3 dents are not in the game (fix/visible-deformation was never merged into main, which sync copies), so an Opus merge lane was started. A4 S-reverse is in OpenCity (bcd2f98).
- 2026-12-04 08:40: A3 is back in the playable build (Sol: 61176bd/cfee03f/435ac09, GameSystems c6a9e8f). Dents are visible on all tiers in close-ups and S-reverse (A4) is verified; the every-angle check is still open. The codex window hit 100% again (resets 12:40), so the A7f and carjack-smoke codex lanes were cancelled. Two Sonnet lanes on the main Claude account started: A7f, and the remaining A3 checks plus the B1 smokes and a lock ENOENT fix.
- 2026-12-03 20:05: The user asked to use Claude NT for now. B1 (Opus) and A1/A2 (Sonnet) were relaunched on the Claude NT provider to continue from their uncommitted work; the 21:12 resume was cancelled.
- 2026-12-03 19:58: The Opus B1 lane hit the Claude 5-hour limit mid-B1 (resets 21:10); its uncommitted edits stay in the checkout. A resume is scheduled for 21:12.
- 2026-12-03: A7c is done (render wake fixed, LOW hitch gone, glass warm-up). C2 itself adds only about 4 draws; the remaining tail is CPU draw submission from traffic and pedestrians. A7d started (Sol).
- 2026-12-03: A6b joint limits are done (GS feature/anim-limits d37f851, 28/28 anim-graph tests, about +1–4 µs per update). The Opus lane continues with B1 car entry in OpenCity.
- 2026-12-03: C2 is done (five districts: Ledger Heights, Alderbank, Brindle Quay, Cinderworks, Mallowmere Park; 51 streamed tiles; Outer Reach highway; 2.48 km drive, worst frame 17.7 ms). Combined-build p95 regressed on every tier (MEDIUM 10.5→20.2 ms), passed to A7c. B3 melee started (Sol).
- 2026-12-03: B9 is done (V replays 20 s on HIGH/MEDIUM/LOW, Z photo mode, 0.20 ms p95 recording; the 72 km/h wall replay shows the hood gone and the engine bay smoking). Back to four lanes (Opus A6b/B1, Sonnet A1, Sol C2, Sol A7c); B3 melee starts at the next free slot.
- 2026-12-03: The user approved the A6 animations and asked for a skeleton rig with bend and rotation limits. A6b (joint limits) started on Opus as a fifth lane, because it works in a GameSystems worktree; B1 follows in the same lane. B3 melee and C6 motorbikes are now unblocked and queued.
- 2026-12-03: A7b and A3b are done (fewer draws, darker near glass, the Aster reads as closed). The C3 21 FPS was the render wake policy, not emergency logic. A7c started (Sol): fix the HIGH/LOW p95 regression and render at the full rate whenever something visible moves.
- 2026-12-03: C8 is done (ATMs, convenience and ammo shops, repair and respray bay, one registered car stored at Wren Flat; GPU, crash and tyre-shot smokes green again). B9 crash replay and photo mode started (Sol), since A3 is verified.
- 2026-12-03: C3 is done (Quay Medical ambulances, Slate Fire & Rescue engines, paramedic and firefighter shifts). Its HIGH ambulance capture shows 21 FPS; that and A3b (darker near glass) were given to the A7b lane. C2 districts started (Sol), now that city/generate.js is clean.
- 2026-12-03: A3 and A4 are verified (dents on all tiers and both backends, PIT fixed, S reverses), waiting for the Wave A merge. The roof is present; near glass at 0.28 opacity makes the cabin read as open (fix queued as A3b: darker, more opaque near glass, after C3 releases vehicles/visuals.js). C8 broke the GPU smoke body count and the vehicle-crash plaza, sent to C8. Physics leftovers sent to the Sonnet A1 lane. A7b started (Sol).
- 2026-12-03: C7 is done (taxi on Shift+J, two races, six jumps, 24 collectibles, stats in Esc). The vehicle smoke's tyre-shot fixture is blocked by the C8 armory wall, passed to C8. The C7 jump screenshot still shows the Aster without a roof (A3). C3 emergency services started (Sol).
- 2026-12-03: B6 is done (24-min day, Y cycles weather, streetlights and lamps on all tiers, wet braking 18.71→19.59 m). A focused PIT run passed after the damage-lane changes. C7 side activities started (Sol); C2 districts waits because the A3 lane has uncommitted edits in city/generate.js.
- 2026-12-03: C1 is done (three missions passed with a wreck and retry each, courier job, three save slots, Wren Flat safehouse, phone on O). Crime smoke still fails the PIT dent check (A3 lane). C8 shops started (Sol), since B4 left ATMs, shop inventory and vehicle ownership open.
- 2026-12-03: B5 is done (minimap, GPS, pause map, settings, gamepad). Its screenshot shows the player's Aster with no roof, passed to the A3 lane. The rest of Wave B is blocked on A1, A3 or the A6 approval, so C1 missions started (Sol).
- 2026-12-03: B4 is done and verified with player input. src/vendor differs from gs-main in 11 files because lanes synced from their own branches; reconcile at integration. B6 started (Sol).
- 2026-12-03 11:10: Opus (A3/A4) and Sonnet (A1/A2) hit the Claude 5-hour limit and were resumed at reset with their uncommitted work. A5 is done. B2 is done, and GameSystems `main` was fast-forwarded to 9562ed7 (sound pass). B4 and B5 started (Sol).
- 2026-12-03: A7 finished in part (static city batching; the vehicle draws are left for A7b after A3). B2 sound started (Sol). The A6 review page is published at www.dionysus.dk/webxr/OpenCity/ through a tunnel.
- 2026-12-03: A6 is at the review gate (e0baa39; truck climb and hunch/slide poses are stiff, there are no steering wheels in the models). The review page is served on :5491. A7 started (Sol).
- 2026-12-03: added A7 graphics optimisation (next free lane) and Wave D feature discovery, at the user's request.
- 2026-12-03: loop set up. Wave A running: Opus deformation, Sonnet pass-through and drivers, Sol city life, Opus anim-graph.
